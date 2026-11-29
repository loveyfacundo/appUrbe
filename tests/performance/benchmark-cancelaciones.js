const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const { Pool } = require('pg');

const ROOT = path.resolve(__dirname, '../..');
const ARCHIVO_SERVIDOR = path.join(__dirname, 'servidor-benchmark-cancelaciones.js');
const MODO_SMOKE = process.env.CANCEL_BENCH_SMOKE === '1';
const CONCURRENCIA = entero('CANCEL_BENCH_CONCURRENCY', 50, 50);
const DURACION_SEGUNDOS = entero('CANCEL_BENCH_DURATION_SECONDS', MODO_SMOKE ? 2 : 30, MODO_SMOKE ? 1 : 30);
const REPETICIONES = entero('CANCEL_BENCH_REPEATS', MODO_SMOKE ? 1 : 3, MODO_SMOKE ? 1 : 3);
const PENA_ARS = 3145;

function entero(nombre, predeterminado, minimo) {
  const valor = Number(process.env[nombre] || predeterminado);
  if (!Number.isSafeInteger(valor) || valor < minimo) {
    throw new Error(`${nombre} debe ser un entero mayor o igual a ${minimo}`);
  }
  return valor;
}

function percentil(valores, p) {
  if (valores.length === 0) return 0;
  const ordenados = [...valores].sort((a, b) => a - b);
  return Number(ordenados[Math.ceil(p * ordenados.length) - 1].toFixed(3));
}

function esperarMensaje(proceso, tipoEsperado, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const terminar = (fn, valor) => {
      clearTimeout(temporizador);
      proceso.off('message', alRecibir);
      proceso.off('error', alFallar);
      proceso.off('exit', alSalir);
      fn(valor);
    };
    const alRecibir = (mensaje) => {
      if (mensaje.type === 'error') terminar(reject, new Error(mensaje.stack || mensaje.message));
      else if (mensaje.type === tipoEsperado) terminar(resolve, mensaje);
    };
    const alFallar = (error) => terminar(reject, error);
    const alSalir = (codigo) => terminar(reject, new Error(`El servidor de benchmark terminó (${codigo})`));
    const temporizador = setTimeout(() => terminar(reject, new Error(`Tiempo agotado esperando ${tipoEsperado}`)), timeoutMs);
    proceso.on('message', alRecibir);
    proceso.once('error', alFallar);
    proceso.once('exit', alSalir);
  });
}

async function iniciarServidor({ connectionString, schema, variante }) {
  const proceso = fork(ARCHIVO_SERVIDOR, [], {
    cwd: ROOT,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    env: {
      ...process.env,
      TEST_DATABASE_URL: connectionString,
      BENCH_SCHEMA: schema,
      BENCH_VARIANT: variante,
      BENCH_PENALTY_ARS: String(PENA_ARS),
      REDIS_URL: '',
      RABBITMQ_URL: ''
    }
  });

  try {
    const ready = await esperarMensaje(proceso, 'ready', 60000);
    const pedir = async (tipoEsperado, solicitud) => {
      const respuesta = esperarMensaje(proceso, tipoEsperado);
      proceso.send(solicitud);
      return (await respuesta).data;
    };
    return {
      url: `http://127.0.0.1:${ready.port}`,
      resetMetricas: () => pedir('metrics-reset', { type: 'reset-metrics' }),
      leerMetricas: () => pedir('metrics', { type: 'read-metrics' }),
      cerrar: async () => {
        const detenido = esperarMensaje(proceso, 'stopped');
        const salida = new Promise((resolve, reject) => {
          proceso.once('error', reject);
          proceso.once('exit', (codigo) => codigo === 0
            ? resolve()
            : reject(new Error(`El servidor de benchmark terminó con código ${codigo}`)));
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
    throw error;
  }
}

function crearDatos(ids, estado) {
  const parametros = [];
  const filas = ids.map(({ viajeId, pasajeroId, conductorId }) => {
    const base = parametros.length;
    parametros.push(
      viajeId,
      pasajeroId,
      conductorId,
      JSON.stringify({ latitud: -34, longitud: -58, direccion: 'Origen de prueba' }),
      JSON.stringify({ latitud: -35, longitud: -59, direccion: 'Destino de prueba' }),
      estado
    );
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::jsonb, $${base + 5}::jsonb, $${base + 6}, NOW(), NOW())`;
  });
  return {
    parametros,
    sql: `INSERT INTO viajes (id, pasajero_id, conductor_id, origen, destino, estado, creado_en, actualizado_en) VALUES ${filas.join(',')}`
  };
}

async function sembrar(pool, escenario) {
  const estado = 'DRIVER_ARRIVING';
  const ids = Array.from({ length: CONCURRENCIA }, () => ({
    viajeId: crypto.randomUUID(),
    pasajeroId: crypto.randomUUID(),
    conductorId: crypto.randomUUID()
  }));
  const datos = crearDatos(ids, estado);
  await pool.query(datos.sql, datos.parametros);
  return ids;
}

async function pedirOperacion({ baseUrl, viaje, tipo, escenario }) {
  const inicio = process.hrtime.bigint();
  const cancelar = tipo === 'cancelar';
  const ruta = cancelar ? '/cancel' : '/transition';
  const respuesta = await fetch(`${baseUrl}${ruta}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json'
    },
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({
      tripId: viaje.viajeId,
      passengerId: viaje.pasajeroId,
      driverId: viaje.conductorId,
      status: 'IN_PROGRESS',
      idempotencyKey: crypto.randomUUID(),
      correlationId: crypto.randomUUID()
    })
  });
  const texto = await respuesta.text();
  const latenciaMs = Number(process.hrtime.bigint() - inicio) / 1e6;
  if (respuesta.status === 200) return { latenciaMs, estado: 'ok' };
  if (respuesta.status === 409) return { latenciaMs, estado: 'conflicto' };
  throw new Error(`HTTP ${respuesta.status} ${ruta}: ${texto.slice(0, 300)}`);
}

async function validarLote(pool, ids, variante, escenario) {
  const idsViajes = ids.map((fila) => fila.viajeId);
  const resultado = await pool.query(
    `SELECT v.id, v.estado,
            COUNT(h.id)::integer AS total_historial,
            COUNT(*) FILTER (WHERE h.estado = 'CANCELLED_BY_PASSENGER')::integer AS cancelaciones,
            MAX(h.penalidad_ars) FILTER (WHERE h.estado = 'CANCELLED_BY_PASSENGER') AS penalidad_cancelacion,
            COUNT(DISTINCT h.estado_previo)::integer AS estados_previos_distintos,
            MAX(h.estado_previo) FILTER (WHERE h.estado = 'CANCELLED_BY_PASSENGER') AS estado_previo_cancelacion
       FROM viajes v
       LEFT JOIN historial_estados_viaje h ON h.viaje_id = v.id
      WHERE v.id = ANY($1::uuid[])
      GROUP BY v.id, v.estado`,
    [idsViajes]
  );
  let inconsistencias = 0;
  for (const fila of resultado.rows) {
    const estadoFinalValido = escenario === 'llegada'
      ? ['CANCELLED_BY_PASSENGER', 'DRIVER_ARRIVING'].includes(fila.estado)
      : ['CANCELLED_BY_PASSENGER', 'IN_PROGRESS'].includes(fila.estado);
    const penalidadEsperada = escenario === 'llegada' && fila.estado_previo_cancelacion === 'ASSIGNED'
      ? 0
      : PENA_ARS;
    const historialValido = fila.cancelaciones <= 1 &&
      (fila.cancelaciones === 0 || fila.penalidad_cancelacion === penalidadEsperada);
    const ingenuaAceptoEstadosObsoletos = variante === 'ingenua' &&
      (fila.total_historial !== 2 || fila.estados_previos_distintos === 1 ||
        (escenario === 'inicio' && fila.cancelaciones !== 1));
    if (!estadoFinalValido || !historialValido || ingenuaAceptoEstadosObsoletos) inconsistencias += 1;
  }
  return inconsistencias;
}

async function medirVariante({ pool, connectionString, schema, variante, escenario, repeticion }) {
  const servidor = await iniciarServidor({ connectionString, schema, variante });
  const latencias = [];
  let solicitudes = 0;
  let carrerasInvalidas = 0;
  let lote = 0;
  try {
    await servidor.resetMetricas();
    const inicio = Date.now();
    const fin = inicio + DURACION_SEGUNDOS * 1000;
    while (Date.now() < fin) {
      const ids = await sembrar(pool, escenario);
      const resultados = await Promise.all(ids.map(async (id) => {
        return Promise.all([
          pedirOperacion({ baseUrl: servidor.url, viaje: id, tipo: 'cancelar', escenario }),
          pedirOperacion({ baseUrl: servidor.url, viaje: id, tipo: 'transicionar', escenario })
        ]);
      }));
      for (const pareja of resultados) latencias.push(...pareja.map((r) => r.latenciaMs));
      solicitudes += resultados.length * 2;
      carrerasInvalidas += await validarLote(pool, ids, variante, escenario);
      lote += 1;
    }
    const duracionSegundos = (Date.now() - inicio) / 1000;
    const metricasServidor = await servidor.leerMetricas();
    const informe = {
      escenario,
      variante,
      repeticion,
      concurrenciaCarreras: CONCURRENCIA,
      duracionSegundos: Number(duracionSegundos.toFixed(2)),
      carreras: lote * CONCURRENCIA,
      solicitudesHttp: solicitudes,
      solicitudesPorSegundo: Number((solicitudes / duracionSegundos).toFixed(2)),
      p50Ms: percentil(latencias, 0.50),
      p95Ms: percentil(latencias, 0.95),
      p99Ms: percentil(latencias, 0.99),
      eventLoopP99ServidorMs: metricasServidor.eventLoopLagP99Ms,
      eventLoopMaxServidorMs: metricasServidor.eventLoopLagMaxMs,
      rssMaxServidorMiB: metricasServidor.maxRssMiB,
      heapMaxServidorMiB: metricasServidor.maxHeapUsedMiB,
      carrerasInvalidas
    };
    console.log(JSON.stringify(informe));
    return informe;
  } finally {
    await servidor.cerrar();
  }
}

async function ejecutar() {
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!connectionString) throw new Error('Definí TEST_DATABASE_URL con una base de pruebas dedicada.');
  const url = new URL(connectionString);
  if (!/test|bench/i.test(url.pathname)) {
    throw new Error('La base debe tener test o bench en el nombre; no se ejecuta contra una base de aplicación.');
  }

  const admin = new Pool({ connectionString });
  const schema = `bench_cancel_${crypto.randomUUID().replace(/-/g, '')}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString, options: `-c search_path=${schema},public`, max: 8 });
  const resultados = [];
  try {
    const { aplicarMigraciones } = require('../../servicios/viajes/src/infra/db/aplicar-migraciones');
    await aplicarMigraciones(pool);
    const version = await pool.query('SHOW server_version');
    for (const escenario of ['inicio']) {
      for (let repeticion = 1; repeticion <= REPETICIONES; repeticion += 1) {
        const orden = repeticion % 2 === 1 ? ['ingenua', 'final'] : ['final', 'ingenua'];
        for (const variante of orden) {
          resultados.push(await medirVariante({ pool, connectionString, schema, variante, escenario, repeticion }));
        }
      }
    }
    console.log(JSON.stringify({
      reporte: 'benchmark-cancelaciones-http',
      node: process.version,
      plataforma: `${os.type()} ${os.release()} ${os.arch()}`,
      cpuLogicos: os.cpus().length,
      memoriaHostGiB: Number((os.totalmem() / 1024 ** 3).toFixed(2)),
      postgresql: version.rows[0].server_version,
      concurrenciaCarreras: CONCURRENCIA,
      operacionesHttpConcurrentes: CONCURRENCIA * 2,
      duracionObjetivoSegundos: DURACION_SEGUNDOS,
      repeticiones: REPETICIONES,
      resultados
    }, null, 2));
    if (resultados.some((r) => r.variante === 'final' && r.carrerasInvalidas > 0)) process.exitCode = 1;
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
}

ejecutar().catch((error) => {
  console.error('Falló la medición HTTP de la carrera de cancelación', error);
  process.exitCode = 1;
});
