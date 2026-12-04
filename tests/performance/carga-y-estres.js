const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { crearTokenParaTest } = require('../../servicios/viajes/tests/test-jwt');

const ROOT = path.resolve(__dirname, '../..');
const ARCHIVO_SERVIDOR = path.join(__dirname, 'servidor-carga-estres.js');

function leerEnteroPositivo(valor, predeterminado, minimo = 1) {
  if (valor === undefined || valor === '') return predeterminado;
  const numero = Number(valor);
  if (!Number.isSafeInteger(numero) || numero < minimo) {
    throw new Error(`Se esperaba un entero >= ${minimo}, se recibió: ${valor}`);
  }
  return numero;
}

/**
 * Parsea una lista separada por comas de escalones de usuarios virtuales (VUs).
 */
function parsearEscalones(valor, predeterminados = [10, 25, 50, 100, 150, 200]) {
  if (!valor) return [...predeterminados];
  const escalones = String(valor)
    .split(',')
    .map((parte) => Number(parte.trim()))
    .filter((numero) => Number.isSafeInteger(numero) && numero >= 1);
  if (escalones.length === 0) {
    throw new Error(`STRESS_STAGES inválido: ${valor}`);
  }
  return escalones;
}

/**
 * Calcula un percentil (0 < p <= 1) sobre una lista de números positivos.
 */
function percentil(valores, p) {
  if (!valores || valores.length === 0) return 0;
  const ordenados = [...valores].sort((a, b) => a - b);
  const indice = Math.min(ordenados.length - 1, Math.max(0, Math.ceil(p * ordenados.length) - 1));
  return Number(ordenados[indice].toFixed(2));
}

/**
 * Resume latencias y códigos HTTP acumulados por el ejecutor de carga/estrés.
 */
function resumirMuestras(muestras, duracionSegundos) {
  const latencias = [];
  const porEstado = {};
  const porOperacion = new Map();
  let exitosas = 0;
  let erroresRed = 0;
  let errores5xx = 0;
  let rateLimited = 0;

  for (const muestra of muestras) {
    latencias.push(muestra.latenciaMs);
    const claveEstado = muestra.errorRed ? 'NETWORK_ERROR' : String(muestra.status);
    porEstado[claveEstado] = (porEstado[claveEstado] || 0) + 1;

    if (muestra.errorRed) {
      erroresRed += 1;
    } else if (muestra.status >= 500) {
      errores5xx += 1;
    } else if (muestra.status === 429) {
      rateLimited += 1;
    } else if (muestra.status >= 200 && muestra.status < 400) {
      exitosas += 1;
    }

    let grupo = porOperacion.get(muestra.operacion);
    if (!grupo) {
      grupo = { latencias: [], exitosas: 0, errores: 0 };
      porOperacion.set(muestra.operacion, grupo);
    }
    grupo.latencias.push(muestra.latenciaMs);
    if (muestra.errorRed || muestra.status >= 500) grupo.errores += 1;
    else if (muestra.status >= 200 && muestra.status < 400) grupo.exitosas += 1;
  }

  const total = muestras.length;
  const sumaLatencias = latencias.reduce((acum, valor) => acum + valor, 0);
  const endpoints = {};
  for (const [operacion, datos] of porOperacion.entries()) {
    endpoints[operacion] = {
      requests: datos.latencias.length,
      ok: datos.exitosas,
      serverErrors: datos.errores,
      p50Ms: percentil(datos.latencias, 0.5),
      p95Ms: percentil(datos.latencias, 0.95),
      p99Ms: percentil(datos.latencias, 0.99),
      maxMs: datos.latencias.length ? Number(Math.max(...datos.latencias).toFixed(2)) : 0
    };
  }

  const erroresCriticos = erroresRed + errores5xx;
  return {
    requests: total,
    ok: exitosas,
    rateLimited429: rateLimited,
    serverOrNetworkErrors: erroresCriticos,
    criticalErrorRatePercent: total > 0 ? Number(((erroresCriticos / total) * 100).toFixed(3)) : 0,
    throughputPerSecond: duracionSegundos > 0 ? Number((total / duracionSegundos).toFixed(2)) : 0,
    latencyMs: {
      min: latencias.length ? Number(Math.min(...latencias).toFixed(2)) : 0,
      avg: latencias.length ? Number((sumaLatencias / latencias.length).toFixed(2)) : 0,
      p50: percentil(latencias, 0.5),
      p95: percentil(latencias, 0.95),
      p99: percentil(latencias, 0.99),
      max: latencias.length ? Number(Math.max(...latencias).toFixed(2)) : 0
    },
    statusCounts: porEstado,
    endpoints
  };
}

/**
 * Identifica el primer escalón de estrés donde se supera algún umbral de degradación.
 */
function detectarPuntoDeDegradacion(etapas, {
  maxP95Ms = 500,
  maxEventLoopLagP99Ms = 150,
  maxCriticalErrorRatePercent = 1
} = {}) {
  for (const etapa of etapas) {
    if (etapa.esCooldown) continue;
    const razones = [];
    if (etapa.latencyMs.p95 > maxP95Ms) {
      razones.push(`p95=${etapa.latencyMs.p95}ms > ${maxP95Ms}ms`);
    }
    if (etapa.server.eventLoopLagP99Ms > maxEventLoopLagP99Ms) {
      razones.push(`eventLoopLagP99=${etapa.server.eventLoopLagP99Ms}ms > ${maxEventLoopLagP99Ms}ms`);
    }
    if (etapa.criticalErrorRatePercent > maxCriticalErrorRatePercent) {
      razones.push(`errorRate=${etapa.criticalErrorRatePercent}% > ${maxCriticalErrorRatePercent}%`);
    }
    if (razones.length > 0) {
      return { vus: etapa.vus, reasons: razones };
    }
  }
  return null;
}

function esperarMensaje(proceso, tipoEsperado, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const finalizar = (fn, valor) => {
      clearTimeout(temporizador);
      proceso.off('message', alRecibir);
      proceso.off('error', alFallar);
      proceso.off('exit', alSalir);
      fn(valor);
    };
    const alRecibir = (mensaje) => {
      if (mensaje.type === 'error') finalizar(reject, new Error(mensaje.stack || mensaje.message));
      else if (mensaje.type === tipoEsperado) finalizar(resolve, mensaje);
    };
    const alFallar = (error) => finalizar(reject, error);
    const alSalir = (codigo) => finalizar(
      reject,
      new Error(`El servidor terminó inesperadamente (${codigo})`)
    );
    const temporizador = setTimeout(
      () => finalizar(reject, new Error(`Tiempo agotado esperando ${tipoEsperado}`)),
      timeoutMs
    );
    proceso.on('message', alRecibir);
    proceso.once('error', alFallar);
    proceso.once('exit', alSalir);
  });
}

async function iniciarServidorAislado({ rateLimitMultiplier = 10000 } = {}) {
  const erroresStderr = [];
  const proceso = fork(ARCHIVO_SERVIDOR, [], {
    cwd: ROOT,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: {
      ...process.env,
      NODE_ENV: 'development',
      BENCH_RATE_LIMIT_MULTIPLIER: String(rateLimitMultiplier),
      REDIS_URL: '',
      RABBITMQ_URL: ''
    }
  });
  proceso.stderr?.on('data', (chunk) => {
    erroresStderr.push(chunk.toString('utf8'));
  });

  try {
    const ready = await esperarMensaje(proceso, 'ready', 30000);
    const pedir = async (tipoEsperado, solicitud) => {
      const respuesta = esperarMensaje(proceso, tipoEsperado);
      proceso.send(solicitud);
      return (await respuesta).data;
    };
    return {
      url: `http://127.0.0.1:${ready.port}`,
      secret: ready.secret,
      resetMetricas: () => pedir('metrics-reset', { type: 'reset-metrics' }),
      leerMetricas: () => pedir('metrics', { type: 'read-metrics' }),
      cerrar: async () => {
        const detenido = esperarMensaje(proceso, 'stopped');
        const salida = new Promise((resolve, reject) => {
          proceso.once('error', reject);
          proceso.once('exit', (codigo) => (codigo === 0
            ? resolve()
            : reject(new Error(`Servidor finalizó con código ${codigo}: ${erroresStderr.join('')}`))));
        });
        proceso.send({ type: 'stop' });
        await detenido;
        if (proceso.connected) proceso.disconnect();
        await salida;
      }
    };
  } catch (error) {
    if (proceso.connected) proceso.disconnect();
    if (proceso.exitCode === null) proceso.kill();
    throw new Error(`${error.message}\n${erroresStderr.join('')}`);
  }
}

async function ejecutarPeticion(baseUrl, ruta, {
  operacion,
  metodo = 'GET',
  cookie,
  token,
  cuerpo,
  idempotencyKey
} = {}) {
  const headers = { 'x-correlation-id': crypto.randomUUID() };
  if (cookie) headers.cookie = cookie;
  if (token) headers.authorization = `Bearer ${token}`;
  if (cuerpo !== undefined) headers['content-type'] = 'application/json';
  if (!['GET', 'HEAD'].includes(metodo)) {
    headers['idempotency-key'] = idempotencyKey || crypto.randomUUID();
  }

  const inicio = process.hrtime.bigint();
  try {
    const respuesta = await fetch(`${baseUrl}${ruta}`, {
      method: metodo,
      headers,
      signal: AbortSignal.timeout(10000),
      body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo)
    });
    const texto = await respuesta.text();
    const latenciaMs = Number(process.hrtime.bigint() - inicio) / 1e6;
    let body = null;
    if (texto) {
      try {
        body = JSON.parse(texto);
      } catch {
        body = texto;
      }
    }
    return {
      muestra: {
        operacion,
        status: respuesta.status,
        latenciaMs,
        errorRed: false
      },
      headers: respuesta.headers,
      body
    };
  } catch {
    return {
      muestra: {
        operacion,
        status: 0,
        latenciaMs: Number(process.hrtime.bigint() - inicio) / 1e6,
        errorRed: true
      },
      headers: null,
      body: null
    };
  }
}

async function registrarActores({ baseUrl, secret, pasajerosCount, choferesCount }) {
  const adminToken = crearTokenParaTest(crypto.randomUUID(), {
    roles: ['administrador'],
    exp: Math.floor(Date.now() / 1000) + 3600
  }, secret);

  const registrarUno = async (role, indice) => {
    const email = `${role}-${indice}-${crypto.randomUUID().slice(0, 8)}@appurbe.test`;
    const res = await ejecutarPeticion(baseUrl, '/api/v1/identidad/registro', {
      operacion: 'identidad:registro',
      metodo: 'POST',
      cuerpo: {
        name: `${role} ${indice}`,
        email,
        password: 'clave-perf-segura-2026',
        role
      }
    });
    if (res.muestra.status !== 201) {
      throw new Error(`No se pudo registrar ${role} ${indice}: HTTP ${res.muestra.status}`);
    }
    const setCookie = res.headers.get('set-cookie') || '';
    const cookie = setCookie.split(';')[0];
    if (!cookie.startsWith('appurbe_session=')) {
      throw new Error(`El registro de ${role} ${indice} no devolvió cookie appurbe_session`);
    }
    return {
      id: res.body.user.id,
      email,
      cookie,
      token: res.body.accessToken
    };
  };

  const pasajeros = await Promise.all(
    Array.from({ length: pasajerosCount }, (_, i) => registrarUno('pasajero', i))
  );

  const choferes = await Promise.all(
    Array.from({ length: choferesCount }, async (_, i) => {
      const chofer = await registrarUno('chofer', i);
      const lat = Number((-27.4514 + (i % 10) * 0.002).toFixed(6));
      const lon = Number((-58.9866 + Math.floor(i / 10) * 0.002).toFixed(6));

      await ejecutarPeticion(baseUrl, '/api/v1/conductores/perfil', {
        operacion: 'setup:perfil',
        metodo: 'POST',
        cookie: chofer.cookie,
        cuerpo: { licenseNumber: `LIC-PERF-${i}`, licenseExpiresAt: '2035-01-01' }
      });
      await ejecutarPeticion(baseUrl, '/api/v1/conductores/vehiculos', {
        operacion: 'setup:vehiculo',
        metodo: 'POST',
        cookie: chofer.cookie,
        cuerpo: {
          plate: `PRF${String(i).padStart(3, '0')}`,
          brand: 'Toyota',
          model: 'Corolla',
          year: 2024,
          capacity: 4
        }
      });
      await ejecutarPeticion(baseUrl, `/api/v1/conductores/${chofer.id}/habilitacion`, {
        operacion: 'setup:habilitar',
        metodo: 'PATCH',
        token: adminToken,
        cuerpo: { enabled: true }
      });
      await ejecutarPeticion(baseUrl, `/api/v1/conductores/${chofer.id}/disponibilidad`, {
        operacion: 'setup:disponibilidad',
        metodo: 'PATCH',
        cookie: chofer.cookie,
        cuerpo: { available: true }
      });
      await ejecutarPeticion(baseUrl, `/api/v1/conductores/${chofer.id}/ubicacion`, {
        operacion: 'setup:ubicacion',
        metodo: 'POST',
        cookie: chofer.cookie,
        cuerpo: { latitude: lat, longitude: lon, accuracyMeters: 8 }
      });

      return { ...chofer, latitude: lat, longitude: lon };
    })
  );

  return { pasajeros, choferes };
}

function puntosDeViaje(indice) {
  const delta = (indice % 15) * 0.001;
  return {
    origin: {
      latitude: Number((-27.4514 + delta).toFixed(6)),
      longitude: Number((-58.9866 + delta).toFixed(6)),
      address: `Av. 25 de Mayo ${100 + indice}, Resistencia`
    },
    destination: {
      latitude: Number((-27.4605 + delta).toFixed(6)),
      longitude: Number((-58.9792 + delta).toFixed(6)),
      address: `Plaza 25 de Mayo ${200 + indice}, Resistencia`
    }
  };
}

async function cicloPasajero(baseUrl, pasajero, iteracion, muestras) {
  const sesion = await ejecutarPeticion(baseUrl, '/api/v1/identidad/sesion', {
    operacion: 'GET /identidad/sesion',
    cookie: pasajero.cookie
  });
  muestras.push(sesion.muestra);

  const puntos = puntosDeViaje(iteracion);
  const cotizacion = await ejecutarPeticion(baseUrl, '/api/v1/tarifas/estimacion', {
    operacion: 'POST /tarifas/estimacion',
    metodo: 'POST',
    cookie: pasajero.cookie,
    cuerpo: puntos
  });
  muestras.push(cotizacion.muestra);

  if (cotizacion.muestra.status === 200 && cotizacion.body?.quoteId) {
    const viaje = await ejecutarPeticion(baseUrl, '/api/v1/viajes', {
      operacion: 'POST /viajes',
      metodo: 'POST',
      cookie: pasajero.cookie,
      cuerpo: { ...puntos, scheduledAt: null, quoteId: cotizacion.body.quoteId }
    });
    muestras.push(viaje.muestra);

    if (viaje.muestra.status === 201 && viaje.body?.id) {
      const consulta = await ejecutarPeticion(baseUrl, `/api/v1/viajes/${viaje.body.id}`, {
        operacion: 'GET /viajes/:id',
        cookie: pasajero.cookie
      });
      muestras.push(consulta.muestra);
    }
  }
}

async function cicloChofer(baseUrl, chofer, iteracion, muestras) {
  const ubicacion = await ejecutarPeticion(baseUrl, `/api/v1/conductores/${chofer.id}/ubicacion`, {
    operacion: 'POST /conductores/:id/ubicacion',
    metodo: 'POST',
    cookie: chofer.cookie,
    cuerpo: {
      latitude: Number((chofer.latitude + (iteracion % 5) * 0.0001).toFixed(6)),
      longitude: Number((chofer.longitude + (iteracion % 5) * 0.0001).toFixed(6)),
      accuracyMeters: 8
    }
  });
  muestras.push(ubicacion.muestra);

  const ofertaActual = await ejecutarPeticion(baseUrl, '/api/v1/viajes/ofertas/actual', {
    operacion: 'GET /viajes/ofertas/actual',
    cookie: chofer.cookie
  });
  muestras.push(ofertaActual.muestra);

  const viajeOfertaId = ofertaActual.body?.offer ? ofertaActual.body?.trip?.id : null;
  if (viajeOfertaId) {
    const aceptar = await ejecutarPeticion(baseUrl, `/api/v1/viajes/${viajeOfertaId}/oferta`, {
      operacion: 'POST /viajes/:id/oferta',
      metodo: 'POST',
      cookie: chofer.cookie,
      cuerpo: { accept: true }
    });
    muestras.push(aceptar.muestra);

    if (aceptar.muestra.status === 200) {
      for (const estado of ['DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED']) {
        const avance = await ejecutarPeticion(baseUrl, `/api/v1/viajes/${viajeOfertaId}/estado`, {
          operacion: 'PATCH /viajes/:id/estado',
          metodo: 'PATCH',
          cookie: chofer.cookie,
          cuerpo: estado === 'COMPLETED'
            ? { status: estado, distanceKm: 4.2, durationMinutes: 11 }
            : { status: estado }
        });
        muestras.push(avance.muestra);
        if (avance.muestra.status !== 200) break;
      }
    }
  }
}

async function ejecutarVentanaConVUs({
  duracionSegundos,
  cantidadVUs,
  pausaEntreIteracionesMs,
  ejecutarVU
}) {
  const muestras = [];
  const inicio = Date.now();
  const fin = inicio + duracionSegundos * 1000;

  await Promise.all(Array.from({ length: cantidadVUs }, async (_, vuIndex) => {
    let iteracion = 0;
    while (Date.now() < fin) {
      await ejecutarVU(vuIndex, iteracion, muestras);
      iteracion += 1;
      if (pausaEntreIteracionesMs > 0 && Date.now() < fin) {
        await new Promise((resolve) => setTimeout(resolve, pausaEntreIteracionesMs));
      }
    }
  }));

  const duracionRealSegundos = (Date.now() - inicio) / 1000;
  return { muestras, duracionRealSegundos };
}

/**
 * Ejecuta el test de carga sostenida simulando usuarios concurrentes con cookies HttpOnly.
 */
async function ejecutarPruebaDeCarga() {
  const pasajerosVus = leerEnteroPositivo(process.env.LOAD_PASSENGER_VUS, 12);
  const choferesVus = leerEnteroPositivo(process.env.LOAD_DRIVER_VUS, 20);
  const healthVus = leerEnteroPositivo(process.env.LOAD_HEALTH_VUS, 3);
  const duracionSegundos = leerEnteroPositivo(process.env.LOAD_DURATION_SECONDS, 8);
  const totalVUs = pasajerosVus + choferesVus + healthVus;

  const servidor = await iniciarServidorAislado({ rateLimitMultiplier: 10000 });
  try {
    const actores = await registrarActores({
      baseUrl: servidor.url,
      secret: servidor.secret,
      pasajerosCount: pasajerosVus,
      choferesCount: choferesVus
    });

    await servidor.resetMetricas();
    const { muestras, duracionRealSegundos } = await ejecutarVentanaConVUs({
      duracionSegundos,
      cantidadVUs: totalVUs,
      pausaEntreIteracionesMs: 15,
      ejecutarVU: async (vuIndex, iteracion, buffer) => {
        if (vuIndex < pasajerosVus) {
          await cicloPasajero(servidor.url, actores.pasajeros[vuIndex], iteracion, buffer);
        } else if (vuIndex < pasajerosVus + choferesVus) {
          await cicloChofer(
            servidor.url,
            actores.choferes[vuIndex - pasajerosVus],
            iteracion,
            buffer
          );
        } else {
          const health = await ejecutarPeticion(servidor.url, '/health', {
            operacion: 'GET /health'
          });
          buffer.push(health.muestra);
        }
      }
    });

    const metricasServidor = await servidor.leerMetricas();
    const resumen = resumirMuestras(muestras, duracionRealSegundos);
    const umbrales = {
      maxP95Ms: 250,
      maxCriticalErrorRatePercent: 0,
      maxEventLoopLagP99Ms: 100
    };
    const aprobado =
      resumen.latencyMs.p95 <= umbrales.maxP95Ms &&
      resumen.criticalErrorRatePercent <= umbrales.maxCriticalErrorRatePercent &&
      metricasServidor.eventLoopLagP99Ms <= umbrales.maxEventLoopLagP99Ms;

    return {
      test: 'load',
      passed: aprobado,
      config: {
        passengerVus: pasajerosVus,
        driverVus: choferesVus,
        healthVus,
        totalVUs,
        durationSeconds: duracionSegundos
      },
      thresholds: umbrales,
      durationSeconds: Number(duracionRealSegundos.toFixed(2)),
      ...resumen,
      server: metricasServidor
    };
  } finally {
    await servidor.cerrar();
  }
}

/**
 * Ejecuta una ráfaga directa contra el rate limiter por defecto para confirmar protección 429 sin 5xx.
 */
async function ejecutarRafagaRateLimit() {
  const servidor = await iniciarServidorAislado({ rateLimitMultiplier: 1 });
  try {
    const email = `burst-${crypto.randomUUID().slice(0, 8)}@appurbe.test`;
    const reg = await ejecutarPeticion(servidor.url, '/api/v1/identidad/registro', {
      operacion: 'burst:registro',
      metodo: 'POST',
      cuerpo: { name: 'Usuario Burst', email, password: 'clave-burst-2026', role: 'pasajero' }
    });
    const cookie = (reg.headers.get('set-cookie') || '').split(';')[0];

    await servidor.resetMetricas();
    const inicio = Date.now();
    const respuestas = await Promise.all(
      Array.from({ length: 100 }, () => ejecutarPeticion(servidor.url, '/api/v1/tarifas/estimacion', {
        operacion: 'POST /tarifas/estimacion (burst)',
        metodo: 'POST',
        cookie,
        cuerpo: puntosDeViaje(1)
      }))
    );
    const duracion = (Date.now() - inicio) / 1000;
    const metricasServidor = await servidor.leerMetricas();
    const resumen = resumirMuestras(respuestas.map((r) => r.muestra), duracion);
    return {
      passed: resumen.rateLimited429 > 0 && resumen.serverOrNetworkErrors === 0,
      ...resumen,
      server: metricasServidor
    };
  } finally {
    await servidor.cerrar();
  }
}

/**
 * Ejecuta el test de estrés escalonado + etapa de enfriamiento y verificación de rate limiting.
 */
async function ejecutarPruebaDeEstres() {
  const escalones = parsearEscalones(process.env.STRESS_STAGES, [10, 25, 50, 100, 150, 200]);
  const segundosPorEscalon = leerEnteroPositivo(process.env.STRESS_STAGE_SECONDS, 4);
  const segundosCooldown = leerEnteroPositivo(process.env.STRESS_COOLDOWN_SECONDS, 3);

  const servidor = await iniciarServidorAislado({ rateLimitMultiplier: 50000 });
  const etapas = [];
  try {
    const poolSize = 25;
    const actores = await registrarActores({
      baseUrl: servidor.url,
      secret: servidor.secret,
      pasajerosCount: poolSize,
      choferesCount: poolSize
    });

    const plan = [
      ...escalones.map((vus, idx) => ({ nombre: `stage-${idx + 1}`, vus, duracion: segundosPorEscalon, esCooldown: false })),
      { nombre: 'cooldown', vus: 5, duracion: segundosCooldown, esCooldown: true }
    ];

    for (const paso of plan) {
      await servidor.resetMetricas();
      const { muestras, duracionRealSegundos } = await ejecutarVentanaConVUs({
        duracionSegundos: paso.duracion,
        cantidadVUs: paso.vus,
        pausaEntreIteracionesMs: 0,
        ejecutarVU: async (vuIndex, iteracion, buffer) => {
          const modo = vuIndex % 3;
          if (modo === 0) {
            const pasajero = actores.pasajeros[vuIndex % actores.pasajeros.length];
            const res = await ejecutarPeticion(servidor.url, '/api/v1/tarifas/estimacion', {
              operacion: 'POST /tarifas/estimacion',
              metodo: 'POST',
              cookie: pasajero.cookie,
              cuerpo: puntosDeViaje(iteracion)
            });
            buffer.push(res.muestra);
          } else if (modo === 1) {
            const chofer = actores.choferes[vuIndex % actores.choferes.length];
            const res = await ejecutarPeticion(servidor.url, `/api/v1/conductores/${chofer.id}/ubicacion`, {
              operacion: 'POST /conductores/:id/ubicacion',
              metodo: 'POST',
              cookie: chofer.cookie,
              cuerpo: {
                latitude: chofer.latitude,
                longitude: chofer.longitude,
                accuracyMeters: 8
              }
            });
            buffer.push(res.muestra);
          } else {
            const res = await ejecutarPeticion(servidor.url, '/health', {
              operacion: 'GET /health'
            });
            buffer.push(res.muestra);
          }
        }
      });

      const metricasServidor = await servidor.leerMetricas();
      const resumen = resumirMuestras(muestras, duracionRealSegundos);
      etapas.push({
        stage: paso.nombre,
        esCooldown: paso.esCooldown,
        vus: paso.vus,
        durationSeconds: Number(duracionRealSegundos.toFixed(2)),
        ...resumen,
        server: metricasServidor
      });
    }
  } finally {
    await servidor.cerrar();
  }

  const rateLimitBurst = await ejecutarRafagaRateLimit();
  const etapasCarga = etapas.filter((e) => !e.esCooldown);
  const cooldown = etapas.find((e) => e.esCooldown);
  const puntoDeDegradacion = detectarPuntoDeDegradacion(etapas);
  const maxRps = Math.max(...etapasCarga.map((e) => e.throughputPerSecond));
  const totalErroresCriticos = etapas.reduce((sum, e) => sum + e.serverOrNetworkErrors, 0);
  const recuperado = Boolean(
    cooldown &&
    cooldown.serverOrNetworkErrors === 0 &&
    cooldown.latencyMs.p95 <= 150 &&
    cooldown.server.eventLoopLagP99Ms <= 50
  );

  return {
    test: 'stress',
    passed: totalErroresCriticos === 0 && recuperado && rateLimitBurst.passed,
    peakThroughputPerSecond: maxRps,
    degradationPoint: puntoDeDegradacion,
    recoveredAfterSpike: recuperado,
    totalServerOrNetworkErrors: totalErroresCriticos,
    stages: etapas.map(({ esCooldown, ...resto }) => resto),
    rateLimitProtectionBurst: rateLimitBurst
  };
}

function leerModo(argv) {
  const arg = argv.find((item) => item.startsWith('--mode='));
  const modo = arg ? arg.split('=')[1] : 'all';
  if (!['load', 'stress', 'all'].includes(modo)) {
    throw new Error(`Modo inválido "${modo}". Usá --mode=load, --mode=stress o --mode=all`);
  }
  return modo;
}

async function main() {
  const modo = leerModo(process.argv.slice(2));
  const reportes = [];
  if (modo === 'load' || modo === 'all') {
    reportes.push(await ejecutarPruebaDeCarga());
  }
  if (modo === 'stress' || modo === 'all') {
    reportes.push(await ejecutarPruebaDeEstres());
  }

  const salida = {
    suite: 'appurbe-load-stress',
    timestamp: new Date().toISOString(),
    environment: {
      node: process.version,
      os: `${os.type()} ${os.release()} ${os.arch()}`,
      logicalCpuCount: os.cpus().length,
      memoryGiB: Number((os.totalmem() / (1024 ** 3)).toFixed(2))
    },
    passed: reportes.every((r) => r.passed),
    reports: reportes
  };

  console.log(JSON.stringify(salida, null, 2));
  if (!salida.passed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error('Falló la ejecución de carga/estrés:', error);
    process.exitCode = 1;
  });
}

module.exports = {
  detectarPuntoDeDegradacion,
  ejecutarPruebaDeCarga,
  ejecutarPruebaDeEstres,
  leerModo,
  parsearEscalones,
  percentil,
  resumirMuestras
};
