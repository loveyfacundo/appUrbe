const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const {
  crearComposicionServidor: crearComposicionServidorBase,
  crearModuloViajes: crearModuloViajesBase
} = require('../src/composicion');
const { crearServidor } = require('../src/servidor');
const { GestorOfertas } = require('../../asignacion/src/gestionar-ofertas');
const { RepositorioOfertasMemoria } = require('../../asignacion/src/repositorio-ofertas-memoria');
const { crearCotizadorDePrueba } = require('../../tarifas/tests/cotizador-prueba');
const { PoliticaCancelaciones } = require('../src/dominio/politica-cancelaciones');

const SECRET = 'clave-de-prueba-de-al-menos-32-caracteres';
const pasajeroId = '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const otroUsuarioId = '8a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const correlationId = '9a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const claveIdempotencia = '3a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const ubicaciones = {
  origin: { latitude: -34.6037, longitude: -58.3816, address: 'Obelisco, CABA' },
  destination: { latitude: -34.6158, longitude: -58.4333, address: 'Palermo, CABA' }
};

const { crearTokenParaTest } = require('./test-jwt');
const { RepositorioFlotaMemoria } = require('../../conductores/src/repositorio-flota');

function crearModuloViajes(dependencias = {}) {
  return crearModuloViajesBase({
    ...dependencias,
    cotizador: dependencias.cotizador || crearCotizadorDePrueba()
  });
}

function crearComposicionServidor(dependencias = {}) {
  return crearComposicionServidorBase({
    ...dependencias,
    cotizador: dependencias.cotizador ||
      dependencias.modulo?.cotizador ||
      crearCotizadorDePrueba()
  });
}

function crearToken(sub, extra = {}) {
  return crearTokenParaTest(sub, extra, SECRET);
}

function crearViajeRequest(baseUrl, opciones = {}) {
  return fetch(`${baseUrl}/api/v1/viajes`, {
    method: 'POST',
    headers: { ...headers(), 'idempotency-key': claveIdempotencia, ...opciones.headers },
    body: opciones.body !== undefined ? opciones.body : JSON.stringify(ubicaciones)
  });
}

function cambiarEstadoRequest(baseUrl, tripId, token, idempotencyKey, status, mediciones = {}) {
  return fetch(`${baseUrl}/api/v1/viajes/${tripId}/estado`, {
    method: 'PATCH',
    headers: {
      ...headers(token),
      'idempotency-key': idempotencyKey
    },
    body: JSON.stringify({ status, ...mediciones })
  });
}

async function iniciarApp(t, opciones = {}) {
  const {
    modulo,
    composicion: composicionInyectada,
    secret = SECRET,
    verificadorPostgres = { verificar: async () => {} },
    repositorioFlota,
    gestorOfertas = null,
    ...opcionesServidor
  } = opciones;
  const composicion = composicionInyectada || crearComposicionServidor({
    modulo,
    secret,
    verificadorPostgres,
    repositorioFlota,
    gestorOfertas
  });
  const app = crearServidor({
    ...opcionesServidor,
    composicion,
    secret
  });
  const servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(async () => {
    composicion.gestorOfertas?.cerrar();
    await new Promise((resolve, reject) => {
      servidor.close((error) => error ? reject(error) : resolve());
    });
  });
  return `http://127.0.0.1:${servidor.address().port}`;
}

function headers(token = crearToken(pasajeroId)) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    'x-correlation-id': correlationId
  };
}

function crearFlotaDisponible(conductorId) {
  const repositorio = new RepositorioFlotaMemoria();
  repositorio.perfiles.set(conductorId, {
    id: conductorId,
    habilitado: true,
    disponible: true
  });
  repositorio.vehiculos.set(conductorId, {
    id: crypto.randomUUID(),
    conductorId,
    plate: 'ABC123'
  });
  return repositorio;
}

function crearLectorSse(cuerpo) {
  const lector = cuerpo.getReader();
  const decodificador = new TextDecoder();
  let buffer = '';
  return {
    lector,
    async siguiente() {
      while (true) {
        const separador = buffer.indexOf('\n\n');
        if (separador >= 0) {
          const trama = buffer.slice(0, separador);
          buffer = buffer.slice(separador + 2);
          const evento = {};
          for (const linea of trama.split('\n')) {
            const separadorCampo = linea.indexOf(':');
            if (separadorCampo < 0) continue;
            const campo = linea.slice(0, separadorCampo);
            const valor = linea.slice(separadorCampo + 1).trimStart();
            if (campo === 'data') evento.data = valor;
            if (campo === 'event') evento.event = valor;
            if (campo === 'id') evento.id = valor;
          }
          if (evento.event) return { ...evento, data: JSON.parse(evento.data) };
          continue;
        }
        const { value, done } = await lector.read();
        if (done) throw new Error('El canal SSE terminó antes de recibir un evento');
        buffer += decodificador.decode(value, { stream: true });
      }
    }
  };
}

test('HTTP crea, consulta y cancela viajes según el contrato', async (t) => {
  const modulo = crearModuloViajes({
    politicaCancelaciones: new PoliticaCancelaciones({
      penalidadPasajeroAlLlegarArs: 1500,
      limiteCancelaciones: 4,
      periodoCancelacionesMs: 14 * 24 * 60 * 60 * 1000,
      bloqueoCancelacionesMs: 12 * 60 * 60 * 1000
    })
  });
  const driverId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const repositorioFlota = crearFlotaDisponible(driverId);
  await repositorioFlota.guardarUbicacion({
    conductorId: driverId,
    latitude: ubicaciones.origin.latitude,
    longitude: ubicaciones.origin.longitude,
    accuracyMeters: 8,
    recordedAt: new Date().toISOString()
  });
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    repositorioFlota,
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const politicaResponse = await fetch(
    `${baseUrl}/api/v1/viajes/politica-cancelaciones`,
    { headers: headers() }
  );
  assert.equal(politicaResponse.status, 200);
  assert.deepEqual(await politicaResponse.json(), {
    passengerPenaltyAtDriverArrived: 1500,
    maxCancellations: 4,
    periodDays: 14,
    blockHours: 12
  });
  const estimacion = await fetch(`${baseUrl}/api/v1/tarifas/estimacion`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(ubicaciones)
  });
  assert.equal(estimacion.status, 200);
  const cotizacion = await estimacion.json();
  const solicitud = { ...ubicaciones, quoteId: cotizacion.quoteId };
  const crear = await crearViajeRequest(baseUrl, { body: JSON.stringify(solicitud) });
  assert.equal(crear.status, 201);
  assert.equal(crear.headers.get('x-correlation-id'), correlationId);
  const viaje = await crear.json();
  assert.equal(viaje.passengerId, pasajeroId);
  assert.equal(viaje.status, 'DISPATCHING');
  assert.equal(viaje.origin.latitude, ubicaciones.origin.latitude);
  assert.equal(viaje.estimatedAmount, cotizacion.amount);
  assert.equal(viaje.currency, cotizacion.currency);
  assert.equal(viaje.distanceKm, cotizacion.distanceKm);
  assert.equal(viaje.estimatedMinutes, cotizacion.estimatedMinutes);
  assert.deepEqual(viaje.routeGeometry, cotizacion.routeGeometry);

  const reintento = await crearViajeRequest(baseUrl, { body: JSON.stringify(solicitud) });
  assert.equal(reintento.status, 201);
  assert.deepEqual(await reintento.json(), viaje);

  const consultar = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}`, {
    headers: headers()
  });
  assert.equal(consultar.status, 200);
  assert.equal((await consultar.json()).id, viaje.id);

  const cancelarViaje = () => fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/cancelacion`, {
    method: 'POST',
    headers: { ...headers(), 'idempotency-key': '4a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765' },
    body: JSON.stringify({ reason: 'Cambio de planes' })
  });
  const cancelar = await cancelarViaje();
  assert.equal(cancelar.status, 200);
  const cancelado = await cancelar.json();
  assert.equal(cancelado.status, 'CANCELLED_BY_PASSENGER');
  assert.equal(cancelado.cancellation.penaltyAmount, 0);
  const cancelacionRepetida = await cancelarViaje();
  assert.equal(cancelacionRepetida.status, 200);
  assert.deepEqual(await cancelacionRepetida.json(), cancelado);
  assert.equal(modulo.publicador.eventos.filter((evento) =>
    evento.eventType === 'TripCancelled').length, 1);
});

test('HTTP devuelve la penalidad efectiva al cancelar cuando el chofer llegó al origen', async (t) => {
  const modulo = crearModuloViajes({
    politicaCancelaciones: new PoliticaCancelaciones({
      penalidadPasajeroAlLlegarArs: 2300
    })
  });
  const driverId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const viajeSolicitado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia: crypto.randomUUID(),
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(viajeSolicitado.identificador);
  viaje.asignar(driverId);
  viaje.marcarEnCamino(driverId);
  viaje.llegarAlOrigen(driverId);
  await modulo.repositorio.guardar(viaje);

  const baseUrl = await iniciarApp(t, { modulo });
  const respuesta = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.identificador}/cancelacion`,
    {
      method: 'POST',
      headers: { ...headers(), 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ reason: 'Cambio de planes' })
    }
  );
  assert.equal(respuesta.status, 200);
  const cancelado = await respuesta.json();
  assert.equal(cancelado.status, 'CANCELLED_BY_PASSENGER');
  const { occurredAt, ...detallesCancelacion } = cancelado.cancellation;
  assert.deepEqual(detallesCancelacion, {
    actorType: 'PASAJERO',
    previousStatus: 'DRIVER_ARRIVED',
    penaltyAmount: 2300,
    currency: 'ARS',
    reason: 'Cambio de planes',
    actorId: pasajeroId
  });
  assert.ok(Number.isFinite(Date.parse(occurredAt)));
});

test('HTTP permite consultar y registrar el pago simulado de una penalidad propia', async (t) => {
  const modulo = crearModuloViajes({
    politicaCancelaciones: new PoliticaCancelaciones({
      penalidadPasajeroAlLlegarArs: 2300
    })
  });
  const driverId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const tokenPasajero = crearToken(pasajeroId, { roles: ['pasajero'] });
  const viajeSolicitado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia: crypto.randomUUID(),
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(viajeSolicitado.identificador);
  viaje.asignar(driverId).marcarEnCamino(driverId).llegarAlOrigen(driverId);
  await modulo.repositorio.guardar(viaje);

  const baseUrl = await iniciarApp(t, { modulo });
  const cancelacion = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.identificador}/cancelacion`,
    {
      method: 'POST',
      headers: { ...headers(tokenPasajero), 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ reason: 'Cambio de planes' })
    }
  );
  assert.equal(cancelacion.status, 200);

  const consulta = await fetch(`${baseUrl}/api/v1/viajes/penalidades`, {
    headers: headers(tokenPasajero)
  });
  assert.equal(consulta.status, 200);
  const pendientes = await consulta.json();
  assert.equal(pendientes.length, 1);
  assert.equal(pendientes[0].tripId, viaje.identificador);
  assert.equal(pendientes[0].amount, 2300);
  assert.equal(pendientes[0].status, 'PENDING');

  const pagar = () => fetch(
    `${baseUrl}/api/v1/viajes/penalidades/${viaje.identificador}/pago`,
    {
      method: 'POST',
      headers: headers(tokenPasajero)
    }
  );
  const primerPago = await pagar();
  assert.equal(primerPago.status, 200);
  const penalidadPagada = await primerPago.json();
  assert.equal(penalidadPagada.status, 'PAID');
  assert.equal(penalidadPagada.amount, 2300);
  assert.ok(Number.isFinite(Date.parse(penalidadPagada.paidAt)));

  const reintento = await pagar();
  assert.equal(reintento.status, 200);
  assert.deepEqual(await reintento.json(), penalidadPagada);
  const consultaActualizada = await fetch(`${baseUrl}/api/v1/viajes/penalidades`, {
    headers: headers(tokenPasajero)
  });
  assert.equal((await consultaActualizada.json())[0].status, 'PAID');

  const tokenOtroPasajero = crearToken(otroUsuarioId, { roles: ['pasajero'] });
  const pagoAjeno = await fetch(
    `${baseUrl}/api/v1/viajes/penalidades/${viaje.identificador}/pago`,
    {
      method: 'POST',
      headers: headers(tokenOtroPasajero)
    }
  );
  assert.equal(pagoAjeno.status, 404);
});

test('HTTP despacha por proximidad y permite consultar, rechazar y aceptar ofertas', async (t) => {
  const modulo = crearModuloViajes();
  const conductores = [
    '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    '7a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
  ];
  let busqueda;
  const repositorioFlota = {
    buscarCercanos: async (consulta) => {
      busqueda = consulta;
      return conductores.map((driverId, indice) => ({
        driverId,
        distanceMeters: (indice + 1) * 100
      }));
    }
  };
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    repositorioFlota,
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const solicitud = await crearViajeRequest(baseUrl, {
    headers: { 'idempotency-key': crypto.randomUUID() }
  });
  assert.equal(solicitud.status, 201);
  const viaje = await solicitud.json();
  assert.equal(viaje.status, 'DISPATCHING');
  assert.deepEqual(busqueda, {
    latitude: ubicaciones.origin.latitude,
    longitude: ubicaciones.origin.longitude,
    radiusMeters: 5000
  });

  const tokenPrimero = crearToken(conductores[0], { roles: ['chofer'] });
  const tokenSegundo = crearToken(conductores[1], { roles: ['conductor'] });
  const consultarOfertas = (token) => fetch(`${baseUrl}/api/v1/viajes/ofertas`, {
    headers: headers(token)
  });
  const ofertasPrimero = await consultarOfertas(tokenPrimero);
  assert.equal(ofertasPrimero.status, 200);
  const [ofertaPrimera] = await ofertasPrimero.json();
  assert.equal(ofertaPrimera.tripId, viaje.id);
  assert.equal(ofertaPrimera.distanceMeters, 100);
  assert.equal(ofertaPrimera.origin.address, ubicaciones.origin.address);
  assert.deepEqual(await (await consultarOfertas(tokenSegundo)).json(), []);
  const ofertasPasajero = await consultarOfertas(crearToken(pasajeroId, {
    roles: ['pasajero']
  }));
  assert.equal(ofertasPasajero.status, 403);

  const aceptarSinOferta = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.id}/ofertas/respuesta`,
    {
      method: 'POST',
      headers: {
        ...headers(tokenSegundo),
        'idempotency-key': crypto.randomUUID()
      },
      body: JSON.stringify({ accept: true })
    }
  );
  assert.equal(aceptarSinOferta.status, 409);
  assert.equal((await (await consultarOfertas(tokenPrimero)).json()).length, 1);

  const respuestaRechazo = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.id}/ofertas/respuesta`,
    {
      method: 'POST',
      headers: {
        ...headers(tokenPrimero),
        'idempotency-key': crypto.randomUUID()
      },
      body: JSON.stringify({ accept: false })
    }
  );
  assert.equal(respuestaRechazo.status, 200);
  assert.deepEqual(await respuestaRechazo.json(), {
    tripId: viaje.id,
    status: 'DISPATCHING'
  });
  const [ofertaSegunda] = await (await consultarOfertas(tokenSegundo)).json();
  assert.equal(ofertaSegunda.tripId, viaje.id);
  assert.equal(ofertaSegunda.distanceMeters, 200);
  assert.deepEqual(await (await consultarOfertas(tokenPrimero)).json(), []);

  const claveAceptacion = crypto.randomUUID();
  const responderAceptacion = () => fetch(
    `${baseUrl}/api/v1/viajes/${viaje.id}/ofertas/respuesta`,
    {
      method: 'POST',
      headers: {
        ...headers(tokenSegundo),
        'idempotency-key': claveAceptacion
      },
      body: JSON.stringify({ accept: true })
    }
  );
  const aceptada = await responderAceptacion();
  assert.equal(aceptada.status, 200);
  const viajeAsignado = await aceptada.json();
  assert.equal(viajeAsignado.status, 'ASSIGNED');
  assert.equal(viajeAsignado.driverId, conductores[1]);
  const reintento = await responderAceptacion();
  assert.equal(reintento.status, 200);
  assert.deepEqual(await reintento.json(), viajeAsignado);
  assert.deepEqual(await (await consultarOfertas(tokenSegundo)).json(), []);
});

test('HTTP vence una oferta y la entrega al siguiente conductor', async (t) => {
  let ahora = 1000;
  const repositorioOfertas = new RepositorioOfertasMemoria({ reloj: () => ahora });
  const callbacks = [];
  const modulo = crearModuloViajes();
  const conductores = [
    '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    '7a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
  ];
  const gestorOfertas = new GestorOfertas({
    repositorioViajes: modulo.repositorio,
    repositorioOfertas,
    buscadorConductores: async () => conductores.map((id, indice) => ({
      id,
      distanceMeters: (indice + 1) * 100
    })),
    ttlMs: 15000,
    reloj: () => ahora,
    temporizador: (callback, delay) => {
      const temporizador = { callback, delay };
      callbacks.push(temporizador);
      return temporizador;
    },
    cancelarTemporizador: () => {}
  });
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    gestorOfertas,
    repositorioOfertas,
    repositorioFlota: {
      buscarCercanos: async () => conductores.map((driverId, indice) => ({
        driverId,
        distanceMeters: (indice + 1) * 100
      }))
    },
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const solicitud = await crearViajeRequest(baseUrl, {
    headers: { 'idempotency-key': crypto.randomUUID() }
  });
  assert.equal(solicitud.status, 201);
  const viaje = await solicitud.json();
  const tokenPrimero = crearToken(conductores[0], { roles: ['chofer'] });
  const tokenSegundo = crearToken(conductores[1], { roles: ['conductor'] });
  const consultarOfertas = (token) => fetch(`${baseUrl}/api/v1/viajes/ofertas`, {
    headers: headers(token)
  });

  assert.equal((await (await consultarOfertas(tokenPrimero)).json()).length, 1);
  assert.deepEqual(await (await consultarOfertas(tokenSegundo)).json(), []);

  ahora += 15000;
  assert.equal((await (await consultarOfertas(tokenPrimero)).json()).length, 0);
  const ofertasSegundo = await consultarOfertas(tokenSegundo);
  assert.equal(ofertasSegundo.status, 200);
  const [ofertaSegundo] = await ofertasSegundo.json();
  assert.equal(ofertaSegundo.tripId, viaje.id);
  assert.equal(ofertaSegundo.distanceMeters, 200);
  assert.equal(callbacks[0].delay, 15000);
});

test('HTTP marca sin conductor si no hay ubicaciones cercanas vigentes', async (t) => {
  const composicion = crearComposicionServidor({
    modulo: crearModuloViajes(),
    secret: SECRET,
    repositorioFlota: {
      buscarCercanos: async () => []
    },
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const respuesta = await crearViajeRequest(baseUrl, {
    headers: { 'idempotency-key': crypto.randomUUID() }
  });
  assert.equal(respuesta.status, 201);
  const viaje = await respuesta.json();
  assert.equal(viaje.status, 'NO_DRIVERS_AVAILABLE');
});

test('HTTP no ofrece anticipadamente un viaje programado para el futuro', async (t) => {
  let busquedaRealizada = false;
  const composicion = crearComposicionServidor({
    modulo: crearModuloViajes(),
    secret: SECRET,
    repositorioFlota: {
      buscarCercanos: async () => {
        busquedaRealizada = true;
        return [];
      }
    },
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const respuesta = await crearViajeRequest(baseUrl, {
    headers: { 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({
      ...ubicaciones,
      scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
    })
  });
  assert.equal(respuesta.status, 201);
  assert.equal((await respuesta.json()).status, 'REQUESTED');
  assert.equal(busquedaRealizada, false);
});

test('HTTP permite despachar, seguir y cancelar como pasajero un viaje asignado', async (t) => {
  const modulo = crearModuloViajes();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const repositorioFlota = crearFlotaDisponible(conductorId);
  await repositorioFlota.guardarUbicacion({
    conductorId,
    latitude: ubicaciones.origin.latitude,
    longitude: ubicaciones.origin.longitude,
    accuracyMeters: 8,
    recordedAt: new Date().toISOString()
  });
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    repositorioFlota,
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });

  const crear = await crearViajeRequest(baseUrl);
  assert.equal(crear.status, 201);
  const viaje = await crear.json();
  assert.equal(viaje.status, 'DISPATCHING');

  const tokenConductor = crearToken(conductorId, { roles: ['chofer'] });
  const oferta = await fetch(`${baseUrl}/api/v1/viajes/ofertas/actual`, {
    headers: headers(tokenConductor)
  });
  assert.equal(oferta.status, 200);
  const recibida = await oferta.json();
  assert.equal(recibida.offer.driverId, conductorId);
  assert.equal(recibida.trip.id, viaje.id);
  assert.equal(recibida.trip.origin.address, ubicaciones.origin.address);

  const ofertaAjena = await fetch(`${baseUrl}/api/v1/viajes/ofertas/actual`, {
    headers: headers(crearToken(otroUsuarioId, { roles: ['chofer'] }))
  });
  assert.deepEqual(await ofertaAjena.json(), { offer: null, trip: null });

  const asignacionManual = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/asignacion`, {
    method: 'POST',
    headers: {
      ...headers(crearToken(otroUsuarioId, { roles: ['chofer'] })),
      'idempotency-key': crypto.randomUUID()
    }
  });
  assert.equal(asignacionManual.status, 409);

  const aceptar = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/oferta`, {
    method: 'POST',
    headers: { ...headers(tokenConductor), 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ accept: true })
  });
  assert.equal(aceptar.status, 200);
  const asignado = await aceptar.json();
  assert.equal(asignado.trip.status, 'ASSIGNED');
  assert.equal(asignado.trip.driverId, conductorId);
  assert.equal(asignado.trip.passengerId, pasajeroId);

  const actualizarUbicacion = await fetch(`${baseUrl}/api/v1/conductores/${conductorId}/ubicacion`, {
    method: 'POST',
    headers: { ...headers(tokenConductor), 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ latitude: -34.602, longitude: -58.38, accuracyMeters: 8 })
  });
  assert.equal(actualizarUbicacion.status, 200);

  const ubicacionPasajero = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/ubicacion`, {
    headers: headers()
  });
  assert.equal(ubicacionPasajero.status, 200);
  const seguimiento = await ubicacionPasajero.json();
  assert.equal(seguimiento.location.latitude, -34.602);
  assert.equal(Object.hasOwn(seguimiento, 'passengerLocation'), false);

  const respuestaConductor = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.id}/seguimiento/eventos`,
    { headers: headers(tokenConductor) }
  );
  const lector = crearLectorSse(respuestaConductor.body);
  const instantanea = await lector.siguiente();
  assert.equal(instantanea.data.location.latitude, -34.602);
  await lector.lector.cancel();

  const cancelarComoPasajero = await fetch(
    `${baseUrl}/api/v1/viajes/${viaje.id}/cancelacion`,
    {
      method: 'POST',
      headers: { ...headers(), 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ reason: 'Cambio de planes' })
    }
  );
  assert.equal(cancelarComoPasajero.status, 200);
  const cancelado = await cancelarComoPasajero.json();
  assert.equal(cancelado.status, 'CANCELLED_BY_PASSENGER');
  assert.equal(cancelado.cancellation.penaltyAmount, 0);
});

test('HTTP valida entrada y devuelve errores con correlationId', async (t) => {
  const baseUrl = await iniciarApp(t);
  const respuesta = await fetch(`${baseUrl}/api/v1/viajes`, {
    method: 'POST',
    headers: { ...headers(), 'idempotency-key': claveIdempotencia },
    body: JSON.stringify({
      ...ubicaciones,
      origin: { ...ubicaciones.origin, latitude: 91 }
    })
  });
  assert.equal(respuesta.status, 422);
  const error = await respuesta.json();
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.equal(error.correlationId, correlationId);
  assert.ok(Array.isArray(error.details));
});

test('HTTP informa errores de recursos inexistentes y encabezados requeridos', async (t) => {
  const baseUrl = await iniciarApp(t);
  const inexistente = await fetch(
    `${baseUrl}/api/v1/viajes/7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a`,
    { headers: headers() }
  );
  assert.equal(inexistente.status, 404);
  assert.equal((await inexistente.json()).code, 'NOT_FOUND');

  const faltaCorrelacion = await fetch(`${baseUrl}/api/v1/viajes`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${crearToken(pasajeroId)}`,
      'content-type': 'application/json',
      'idempotency-key': claveIdempotencia
    },
    body: JSON.stringify(ubicaciones)
  });
  assert.equal(faltaCorrelacion.status, 422);
  const error = await faltaCorrelacion.json();
  assert.equal(error.code, 'VALIDATION_ERROR');
  assert.match(error.correlationId, /^[0-9a-f-]{36}$/i);
});

test('HTTP rechaza tokens ausentes, inválidos y actores sin permiso', async (t) => {
  const baseUrl = await iniciarApp(t);
  const sinToken = await fetch(`${baseUrl}/api/v1/viajes/7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a`, {
    headers: { 'x-correlation-id': correlationId }
  });
  assert.equal(sinToken.status, 401);

  const tokenInvalido = await fetch(`${baseUrl}/api/v1/viajes/7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a`, {
    headers: { ...headers(), authorization: 'Bearer no-es-un-jwt' }
  });
  assert.equal(tokenInvalido.status, 401);

  const crear = await crearViajeRequest(baseUrl);
  const viaje = await crear.json();
  const noAutorizado = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}`, {
    headers: headers(crearToken(otroUsuarioId))
  });
  assert.equal(noAutorizado.status, 403);
  assert.equal((await noAutorizado.json()).code, 'FORBIDDEN');
});

test('HTTP permite cancelar a un operador solo con el permiso del contrato', async (t) => {
  const driverId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const baseUrl = await iniciarApp(t, { repositorioFlota: crearFlotaDisponible(driverId) });
  const crear = await crearViajeRequest(baseUrl);
  const viaje = await crear.json();
  const operador = crearToken(otroUsuarioId, {
    roles: ['operador'],
    permissions: ['trips:cancel']
  });
  const cancelar = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/cancelacion`, {
    method: 'POST',
    headers: {
      ...headers(operador),
      'idempotency-key': '4a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
    },
    body: JSON.stringify({ reason: 'Cancelación operativa' })
  });
  assert.equal(cancelar.status, 200);
  const cancelado = await cancelar.json();
  assert.equal(cancelado.status, 'CANCELLED_BY_OPERATOR');
  assert.equal(cancelado.cancellation.actorType, 'OPERADOR');
});

test('HTTP rechaza JSON mal formado con error consistente', async (t) => {
  const baseUrl = await iniciarApp(t);
  const respuesta = await fetch(`${baseUrl}/api/v1/viajes`, {
    method: 'POST',
    headers: { ...headers(), 'idempotency-key': claveIdempotencia },
    body: '{'
  });
  assert.equal(respuesta.status, 400);
  const error = await respuesta.json();
  assert.equal(error.code, 'BAD_REQUEST');
  assert.equal(error.correlationId, correlationId);
});

test('health check permanece disponible sin autenticación', async (t) => {
  const baseUrl = await iniciarApp(t);
  const respuesta = await fetch(`${baseUrl}/health`);
  assert.equal(respuesta.status, 200);
  assert.deepEqual(await respuesta.json(), { status: 'ok' });
});

test('readiness check informa que PostgreSQL está disponible', async (t) => {
  const baseUrl = await iniciarApp(t, {
    verificadorPostgres: { verificar: async () => {} }
  });
  const [respuesta, alias] = await Promise.all([
    fetch(`${baseUrl}/health/ready`),
    fetch(`${baseUrl}/ready`)
  ]);
  assert.equal(respuesta.status, 200);
  const cuerpo = {
    status: 'ok',
    dependencies: { postgres: 'ok' }
  };
  assert.deepEqual(await respuesta.json(), cuerpo);
  assert.equal(alias.status, 200);
  assert.deepEqual(await alias.json(), cuerpo);
});

test('readiness check devuelve 503 si PostgreSQL no está disponible', async (t) => {
  const baseUrl = await iniciarApp(t, {
    verificadorPostgres: {
      verificar: async () => {
        throw new Error('connection refused');
      }
    }
  });
  const respuesta = await fetch(`${baseUrl}/health/ready`);
  assert.equal(respuesta.status, 503);
  assert.deepEqual(await respuesta.json(), {
    status: 'unavailable',
    dependencies: { postgres: 'unavailable' }
  });
});

test('readiness informa qué dependencia auxiliar no está disponible', async (t) => {
  const modulo = crearModuloViajes();
  modulo.verificar = async () => {
    const error = new Error('RabbitMQ caído');
    error.dependencia = 'rabbitmq';
    throw error;
  };
  const baseUrl = await iniciarApp(t, { modulo });
  const respuesta = await fetch(`${baseUrl}/health/ready`);
  assert.equal(respuesta.status, 503);
  assert.deepEqual(await respuesta.json(), {
    status: 'unavailable',
    dependencies: { postgres: 'ok', rabbitmq: 'unavailable' }
  });
});

test('HTTP permite al conductor asignado avanzar el estado operativo', async (t) => {
  const modulo = crearModuloViajes();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const creado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    ...{
      origen: { latitud: ubicaciones.origin.latitude, longitud: ubicaciones.origin.longitude, direccion: ubicaciones.origin.address },
      destino: { latitud: ubicaciones.destination.latitude, longitud: ubicaciones.destination.longitude, direccion: ubicaciones.destination.address }
    },
    claveIdempotencia: claveIdempotencia,
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(creado.identificador);
  viaje.asignar(conductorId);
  await modulo.repositorio.guardar(viaje);
  const baseUrl = await iniciarApp(t, { modulo });
  const token = crearToken(conductorId, { roles: ['conductor'] });
  const respuesta = await fetch(`${baseUrl}/api/v1/viajes/${creado.identificador}/estado`, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      'idempotency-key': '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
    },
    body: JSON.stringify({ status: 'DRIVER_ARRIVING' })
  });
  assert.equal(respuesta.status, 200);
  assert.equal((await respuesta.json()).status, 'DRIVER_ARRIVING');
  const llegada = await cambiarEstadoRequest(
    baseUrl,
    creado.identificador,
    token,
    '7a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    'DRIVER_ARRIVED'
  );
  assert.equal(llegada.status, 200);
  assert.equal((await llegada.json()).status, 'DRIVER_ARRIVED');
  const iniciar = await cambiarEstadoRequest(
    baseUrl,
    creado.identificador,
    token,
    '8a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    'IN_PROGRESS'
  );
  assert.equal(iniciar.status, 200);
  const viajeIniciado = await iniciar.json();
  assert.equal(viajeIniciado.status, 'IN_PROGRESS');

  const iniciarRepetido = await cambiarEstadoRequest(
    baseUrl,
    creado.identificador,
    token,
    '8a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    'IN_PROGRESS'
  );
  assert.equal(iniciarRepetido.status, 200);
  assert.deepEqual(await iniciarRepetido.json(), viajeIniciado);

  const completar = await cambiarEstadoRequest(
    baseUrl,
    creado.identificador,
    token,
    '9a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    'COMPLETED',
    { distanceKm: 0, durationMinutes: 0 }
  );
  assert.equal(completar.status, 200);
  const viajeCompletado = await completar.json();
  assert.equal(viajeCompletado.status, 'COMPLETED');
  assert.equal(viajeCompletado.finalAmount, 3100);
  assert.deepEqual(
    modulo.publicador.eventos.slice(-2).map((evento) => evento.eventType),
    ['TripStarted', 'TripCompleted']
  );
  assert.equal(
    modulo.publicador.eventos.at(-2).payload.startedAt,
    viajeIniciado.updatedAt
  );
  assert.equal(
    modulo.publicador.eventos.at(-1).payload.completedAt,
    viajeCompletado.updatedAt
  );
  assert.equal(modulo.publicador.eventos.at(-1).payload.finalAmount, 3100);
  assert.equal(modulo.publicador.eventos.at(-1).payload.currency, 'ARS');
  const historial = await fetch(`${baseUrl}/api/v1/viajes/historial/conductor`, {
    headers: headers(token)
  });
  assert.equal(historial.status, 200);
  const viajesDelConductor = await historial.json();
  assert.equal(viajesDelConductor.find((item) => item.id === creado.identificador).finalAmount, 3100);
});

test('la oferta muestra el nombre del pasajero y el pasajero recibe chofer y vehículo al asignarse', async (t) => {
  const repositorioFlota = new RepositorioFlotaMemoria();
  const composicion = crearComposicionServidor({
    modulo: crearModuloViajes(),
    secret: SECRET,
    repositorioFlota,
    verificadorPostgres: { verificar: async () => {} }
  });
  const baseUrl = await iniciarApp(t, { composicion });
  const registrar = async (name, role) => {
    const respuesta = await fetch(`${baseUrl}/api/v1/identidad/registro`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': correlationId,
        'idempotency-key': crypto.randomUUID()
      },
      body: JSON.stringify({
        name,
        email: `${crypto.randomUUID()}@appurbe.test`,
        password: 'Prueba-segura-123',
        role
      })
    });
    assert.equal(respuesta.status, 201);
    return respuesta.json();
  };
  const pasajero = await registrar('Pasajera Nombre Completo', 'pasajero');
  const chofer = await registrar('Chofer Nombre Completo', 'chofer');
  repositorioFlota.perfiles.set(chofer.user.id, {
    id: chofer.user.id,
    usuarioId: chofer.user.id,
    licenseNumber: 'LIC-TEST',
    licenseExpiresAt: '2030-01-01',
    habilitado: true,
    disponible: true
  });
  repositorioFlota.vehiculos.set(chofer.user.id, {
    id: crypto.randomUUID(),
    conductorId: chofer.user.id,
    plate: 'ABC123',
    brand: 'Toyota',
    model: 'Corolla',
    year: 2022,
    capacity: 4
  });
  await repositorioFlota.guardarUbicacion({
    conductorId: chofer.user.id,
    latitude: ubicaciones.origin.latitude,
    longitude: ubicaciones.origin.longitude,
    accuracyMeters: 8,
    recordedAt: new Date().toISOString()
  });

  const crear = await crearViajeRequest(baseUrl, {
    headers: {
      ...headers(pasajero.accessToken),
      'idempotency-key': crypto.randomUUID()
    }
  });
  assert.equal(crear.status, 201);
  const viaje = await crear.json();
  const consultaOferta = await fetch(`${baseUrl}/api/v1/viajes/ofertas/actual`, {
    headers: headers(chofer.accessToken)
  });
  assert.equal(consultaOferta.status, 200);
  const oferta = await consultaOferta.json();
  assert.equal(oferta.trip.id, viaje.id);
  assert.equal(oferta.trip.passengerName, 'Pasajera Nombre Completo');

  const aceptar = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}/oferta`, {
    method: 'POST',
    headers: {
      ...headers(chofer.accessToken),
      'idempotency-key': crypto.randomUUID()
    },
    body: JSON.stringify({ accept: true })
  });
  assert.equal(aceptar.status, 200);
  const asignado = await aceptar.json();
  assert.equal(asignado.trip.driverName, 'Chofer Nombre Completo');
  assert.deepEqual(asignado.trip.vehicle, {
    plate: 'ABC123',
    brand: 'Toyota',
    model: 'Corolla',
    year: 2022
  });

  const consultarComoPasajero = await fetch(`${baseUrl}/api/v1/viajes/${viaje.id}`, {
    headers: headers(pasajero.accessToken)
  });
  const vistaPasajero = await consultarComoPasajero.json();
  assert.equal(vistaPasajero.driverName, 'Chofer Nombre Completo');
  assert.equal(vistaPasajero.vehicle.plate, 'ABC123');
});

test('el contrato recupera el estimado y el pago de viajes históricos sin tarifas guardadas', async (t) => {
  const modulo = crearModuloViajes();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const creado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia: crypto.randomUUID(),
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(creado.identificador);
  viaje.despachar().asignar(conductorId)
    .marcarEnCamino(conductorId)
    .llegarAlOrigen(conductorId)
    .iniciarEnCurso(conductorId).finalizar(conductorId);
  viaje.montoEstimado = null;
  viaje.montoFinal = null;
  await modulo.repositorio.guardar(viaje);
  await modulo.casosUso.actualizarEstado.cobroSimulado.capturar({
    tripId: viaje.identificador,
    passengerId: pasajeroId,
    amount: 1250,
    currency: 'ARS',
    claveIdempotencia: crypto.randomUUID()
  });

  const baseUrl = await iniciarApp(t, { modulo });
  const respuesta = await fetch(`${baseUrl}/api/v1/viajes/${viaje.identificador}`, {
    headers: headers()
  });
  assert.equal(respuesta.status, 200);
  const contrato = await respuesta.json();
  const cotizacion = await modulo.cotizador.ejecutar({
    origin: ubicaciones.origin,
    destination: ubicaciones.destination
  });
  assert.equal(contrato.estimatedAmount, cotizacion.amount);
  assert.equal(contrato.finalAmount, 1250);
});

test('HTTP permite que solo un conductor acepte el viaje y deduplica el reintento', async (t) => {
  const modulo = crearModuloViajes();
  const creado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia,
    idCorrelacion: correlationId
  });
  const baseUrl = await iniciarApp(t, { modulo });
  const conductores = [
    '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    '7a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
  ];
  const claves = [
    '8a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    '9a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
  ];
  const respuestas = await Promise.all(conductores.map((conductorId, indice) =>
    fetch(`${baseUrl}/api/v1/viajes/${creado.identificador}/asignacion`, {
      method: 'POST',
      headers: {
        ...headers(crearToken(conductorId, { roles: ['conductor'] })),
        'idempotency-key': claves[indice]
      }
    })
  ));
  assert.deepEqual(respuestas.map((respuesta) => respuesta.status).sort(), [200, 409]);
  const ganador = respuestas.find((respuesta) => respuesta.status === 200);
  const viajeAsignado = await ganador.json();
  assert.equal(viajeAsignado.status, 'ASSIGNED');
  assert.ok(conductores.includes(viajeAsignado.driverId));

  const indiceGanador = conductores.indexOf(viajeAsignado.driverId);
  const reintento = await fetch(
    `${baseUrl}/api/v1/viajes/${creado.identificador}/asignacion`,
    {
      method: 'POST',
      headers: {
        ...headers(crearToken(viajeAsignado.driverId, { roles: ['conductor'] })),
        'idempotency-key': claves[indiceGanador]
      }
    }
  );
  assert.equal(reintento.status, 200);
  assert.deepEqual(await reintento.json(), viajeAsignado);
  assert.equal(modulo.publicador.eventos.filter((evento) =>
    evento.eventType === 'DriverAssigned').length, 1);
});

test('HTTP protege ubicación y seguimiento del viaje por pasajero y conductor asignados', async (t) => {
  const modulo = crearModuloViajes();
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    verificadorPostgres: { verificar: async () => {} }
  });
  const app = crearServidor({
    composicion,
    secret: SECRET,
  });
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const creado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia,
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(creado.identificador);
  viaje.asignar(conductorId);
  await modulo.repositorio.guardar(viaje);
  const repositorioFlota = app.locals.repositorioFlota;
  repositorioFlota.perfiles.set(conductorId, {
    id: conductorId,
    habilitado: true,
    disponible: true
  });
  await repositorioFlota.guardarUbicacion({
    conductorId,
    latitude: -34.602,
    longitude: -58.38,
    accuracyMeters: 8,
    recordedAt: new Date().toISOString()
  });

  const servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    servidor.close((error) => error ? reject(error) : resolve());
  }));
  const baseUrl = `http://127.0.0.1:${servidor.address().port}`;
  const ubicacionPath = `${baseUrl}/api/v1/viajes/${creado.identificador}/ubicacion`;
  const seguimientoPath = `${baseUrl}/api/v1/viajes/${creado.identificador}/seguimiento`;

  const ubicacionPasajero = await fetch(ubicacionPath, { headers: headers() });
  assert.equal(ubicacionPasajero.status, 200);
  const respuestaUbicacion = await ubicacionPasajero.json();
  assert.equal(respuestaUbicacion.driverId, conductorId);
  assert.equal(respuestaUbicacion.location.latitude, -34.602);

  const ubicacionAjena = await fetch(ubicacionPath, {
    headers: headers(crearToken(otroUsuarioId))
  });
  assert.equal(ubicacionAjena.status, 403);

  const tokenConductor = crearToken(conductorId, { roles: ['chofer'] });
  const seguimientoConductor = await fetch(seguimientoPath, {
    headers: headers(tokenConductor)
  });
  assert.equal(seguimientoConductor.status, 200);
  assert.equal((await seguimientoConductor.json()).driverId, conductorId);

  const seguimientoAjeno = await fetch(seguimientoPath, {
    headers: headers(crearToken(otroUsuarioId, { roles: ['chofer'] }))
  });
  assert.equal(seguimientoAjeno.status, 403);

  const ubicacionSolicitadaPorConductor = await fetch(ubicacionPath, {
    headers: headers(tokenConductor)
  });
  assert.equal(ubicacionSolicitadaPorConductor.status, 403);
});

test('SSE autoriza pasajero y conductor, actualiza y reconecta con una instantánea actual', async (t) => {
  const modulo = crearModuloViajes();
  const composicion = crearComposicionServidor({
    modulo,
    secret: SECRET,
    verificadorPostgres: { verificar: async () => {} }
  });
  const app = crearServidor({
    composicion,
    secret: SECRET,
    intervaloSeguimientoMs: 20,
  });
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const creado = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId,
    origen: {
      latitud: ubicaciones.origin.latitude,
      longitud: ubicaciones.origin.longitude,
      direccion: ubicaciones.origin.address
    },
    destino: {
      latitud: ubicaciones.destination.latitude,
      longitud: ubicaciones.destination.longitude,
      direccion: ubicaciones.destination.address
    },
    claveIdempotencia,
    idCorrelacion: correlationId
  });
  const viaje = await modulo.repositorio.buscarPorId(creado.identificador);
  viaje.asignar(conductorId);
  await modulo.repositorio.guardar(viaje);
  const repositorioFlota = app.locals.repositorioFlota;
  repositorioFlota.perfiles.set(conductorId, {
    id: conductorId,
    habilitado: true,
    disponible: true
  });
  await repositorioFlota.guardarUbicacion({
    conductorId,
    latitude: -34.602,
    longitude: -58.38,
    accuracyMeters: 8,
    recordedAt: new Date().toISOString()
  });

  const servidor = app.listen(0, '127.0.0.1');
  await once(servidor, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    servidor.close((error) => error ? reject(error) : resolve());
  }));
  const endpoint = `http://127.0.0.1:${servidor.address().port}/api/v1/viajes/${creado.identificador}/seguimiento/eventos`;
  const respuestaPasajero = await fetch(endpoint, { headers: headers() });
  assert.equal(respuestaPasajero.status, 200);
  assert.match(respuestaPasajero.headers.get('content-type'), /text\/event-stream/);
  const lectorPasajero = crearLectorSse(respuestaPasajero.body);
  const inicial = await lectorPasajero.siguiente();
  assert.equal(inicial.event, 'snapshot');
  assert.equal(inicial.data.status, 'ASSIGNED');
  assert.equal(inicial.data.location.latitude, -34.602);

  viaje.marcarEnCamino(conductorId)
    .llegarAlOrigen(conductorId)
    .iniciarEnCurso(conductorId);
  await modulo.repositorio.guardar(viaje);
  await repositorioFlota.guardarUbicacion({
    conductorId,
    latitude: -34.603,
    longitude: -58.381,
    accuracyMeters: 5,
    recordedAt: new Date(Date.now() + 1).toISOString()
  });
  const actualizacion = await lectorPasajero.siguiente();
  assert.equal(actualizacion.event, 'update');
  assert.equal(actualizacion.data.status, 'IN_PROGRESS');
  assert.equal(actualizacion.data.location.latitude, -34.603);

  await lectorPasajero.lector.cancel();
  const respuestaReconectada = await fetch(endpoint, { headers: headers() });
  const lectorReconectado = crearLectorSse(respuestaReconectada.body);
  const instantaneaReconectada = await lectorReconectado.siguiente();
  assert.equal(instantaneaReconectada.event, 'snapshot');
  assert.equal(instantaneaReconectada.data.status, 'IN_PROGRESS');
  assert.equal(instantaneaReconectada.data.location.latitude, -34.603);
  await lectorReconectado.lector.cancel();

  const tokenConductor = crearToken(conductorId, { roles: ['conductor'] });
  const respuestaConductor = await fetch(endpoint, { headers: headers(tokenConductor) });
  const lectorConductor = crearLectorSse(respuestaConductor.body);
  const instantaneaConductor = await lectorConductor.siguiente();
  assert.equal(instantaneaConductor.data.status, 'IN_PROGRESS');
  assert.equal(instantaneaConductor.data.location.latitude, -34.603);
  await lectorConductor.lector.cancel();

  const respuestaAjena = await fetch(endpoint, {
    headers: headers(crearToken(otroUsuarioId, { roles: ['conductor'] }))
  });
  assert.equal(respuestaAjena.status, 403);
  assert.equal((await respuestaAjena.json()).code, 'FORBIDDEN');
});

test('HTTP agrega encabezados de seguridad y limita CORS a los orígenes permitidos', async (t) => {
  const baseUrl = await iniciarApp(t, {
    corsOrigins: ['https://frontend.appurbe.test']
  });
  const permitida = await fetch(`${baseUrl}/health`, {
    headers: { origin: 'https://frontend.appurbe.test' }
  });
  assert.equal(permitida.status, 200);
  assert.equal(permitida.headers.get('x-content-type-options'), 'nosniff');
  const csp = permitida.headers.get('content-security-policy');
  assert.ok(csp);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /worker-src 'self' blob:/);
  assert.match(csp, /https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /https:\/\/photon\.komoot\.io/);
  assert.match(csp, /https:\/\/nominatim\.openstreetmap\.org/);
  assert.match(csp, /https:\/\/router\.project-osrm\.org/);
  assert.equal(csp.includes('upgrade-insecure-requests'), false);
  assert.equal(
    permitida.headers.get('access-control-allow-origin'),
    'https://frontend.appurbe.test'
  );
  assert.equal(
    permitida.headers.get('access-control-allow-credentials'),
    'true'
  );

  const bloqueada = await fetch(`${baseUrl}/health`, {
    headers: { origin: 'https://sitio-no-autorizado.test' }
  });
  assert.equal(bloqueada.headers.get('access-control-allow-origin'), null);

  const forceHttpsAnterior = process.env.FORCE_HTTPS;
  process.env.FORCE_HTTPS = 'true';
  t.after(() => {
    if (forceHttpsAnterior === undefined) delete process.env.FORCE_HTTPS;
    else process.env.FORCE_HTTPS = forceHttpsAnterior;
  });
  const baseUrlHttps = await iniciarApp(t, {
    corsOrigins: ['https://frontend.appurbe.test']
  });
  const respuestaHttps = await fetch(`${baseUrlHttps}/health`);
  assert.match(
    respuestaHttps.headers.get('content-security-policy'),
    /upgrade-insecure-requests/
  );
});

test('HTTP limita intentos de login y operaciones costosas con 429 y headers', async (t) => {
  const baseUrl = await iniciarApp(t, {
    rateLimits: {
      identity: { limit: 10, windowMs: 60_000 },
      login: { limit: 2, windowMs: 60_000 },
      expensive: { limit: 1, windowMs: 60_000 }
    }
  });
  const login = () => fetch(`${baseUrl}/api/v1/identidad/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId
    },
    body: JSON.stringify({ email: 'usuario@appurbe.test', password: 'secreto123' })
  });
  assert.equal((await login()).status, 401);
  assert.equal((await login()).status, 401);
  const limitado = await login();
  assert.equal(limitado.status, 429);
  assert.equal((await limitado.json()).code, 'RATE_LIMIT_EXCEEDED');
  assert.equal(limitado.headers.get('ratelimit-limit'), '2');
  assert.ok(limitado.headers.get('ratelimit-remaining'));
  assert.ok(limitado.headers.get('ratelimit-reset'));
  assert.ok(limitado.headers.get('retry-after'));

  const cotizar = () => fetch(`${baseUrl}/api/v1/tarifas/estimacion`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(ubicaciones)
  });
  assert.equal((await cotizar()).status, 200);
  assert.equal((await cotizar()).status, 429);
});

test('HTTP toma la ventana de login de LOGIN_RATE_LIMIT_WINDOW_MS', async (t) => {
  const ventanaAnterior = process.env.LOGIN_RATE_LIMIT_WINDOW_MS;
  process.env.LOGIN_RATE_LIMIT_WINDOW_MS = '120000';
  t.after(() => {
    if (ventanaAnterior === undefined) {
      delete process.env.LOGIN_RATE_LIMIT_WINDOW_MS;
    } else {
      process.env.LOGIN_RATE_LIMIT_WINDOW_MS = ventanaAnterior;
    }
  });
  const baseUrl = await iniciarApp(t);
  const respuesta = await fetch(`${baseUrl}/api/v1/identidad/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId
    },
    body: JSON.stringify({ email: 'usuario@appurbe.test', password: 'secreto123' })
  });

  assert.equal(respuesta.status, 401);
  assert.equal(respuesta.headers.get('ratelimit-limit'), '5');
  const segundosRestantes = Number(respuesta.headers.get('ratelimit-reset'));
  assert.ok(segundosRestantes > 0 && segundosRestantes <= 120);
});

test('HTTP permite 120 operaciones de viajes por minuto a cada usuario', async (t) => {
  const baseUrl = await iniciarApp(t);
  const consultarOfertas = (conductorId) => fetch(`${baseUrl}/api/v1/viajes/ofertas/actual`, {
    headers: headers(crearToken(conductorId, { roles: ['chofer'] }))
  });

  for (let solicitud = 0; solicitud < 120; solicitud += 1) {
    assert.equal((await consultarOfertas(pasajeroId)).status, 200);
  }
  const limitado = await consultarOfertas(pasajeroId);
  assert.equal(limitado.status, 429);
  assert.equal((await limitado.json()).code, 'RATE_LIMIT_EXCEEDED');
  assert.equal((await consultarOfertas(otroUsuarioId)).status, 200);
});

test('el rate limit Redis se comparte entre instancias del servidor', {
  skip: !process.env.TEST_REDIS_URL
}, async (t) => {
  const { createClient } = require('redis');
  const clienteRedis = createClient({ url: process.env.TEST_REDIS_URL });
  await clienteRedis.connect();
  t.after(() => clienteRedis.quit());

  const rateLimitPrefix = `test:${crypto.randomUUID()}:`;
  const opciones = {
    rateLimitRedisClient: clienteRedis,
    rateLimitPrefix,
    rateLimits: {
      identity: { limit: 10, windowMs: 60_000 },
      login: { limit: 1, windowMs: 60_000 },
      viajes: { limit: 1, windowMs: 60_000 }
    }
  };
  const primeraInstancia = await iniciarApp(t, opciones);
  const segundaInstancia = await iniciarApp(t, opciones);
  const login = (baseUrl) => fetch(`${baseUrl}/api/v1/identidad/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId
    },
    body: JSON.stringify({ email: 'usuario@appurbe.test', password: 'secreto123' })
  });

  assert.equal((await login(primeraInstancia)).status, 401);
  const limitado = await login(segundaInstancia);
  assert.equal(limitado.status, 429);
  assert.equal(limitado.headers.get('ratelimit-limit'), '1');

  const consultarOfertas = (baseUrl) => fetch(`${baseUrl}/api/v1/viajes/ofertas/actual`, {
    headers: headers(crearToken(pasajeroId, { roles: ['chofer'] }))
  });
  assert.equal((await consultarOfertas(primeraInstancia)).status, 200);
  assert.equal((await consultarOfertas(segundaInstancia)).status, 429);
});

test('HTTP rechaza prototype pollution e inyección en campos de búsqueda', async (t) => {
  const baseUrl = await iniciarApp(t);
  const registro = await fetch(`${baseUrl}/api/v1/identidad/registro`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: '{"name":"Usuario Seguro","email":"usuario@appurbe.test","password":"secreto123","__proto__":{"polluted":true}}'
  });
  assert.equal(registro.status, 422);

  const constructorSuperior = await fetch(`${baseUrl}/api/v1/identidad/registro`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: JSON.stringify({
      name: 'Usuario Seguro',
      email: 'constructor@appurbe.test',
      password: 'secreto123',
      constructor: { prototype: { polluted: true } }
    })
  });
  assert.equal(constructorSuperior.status, 422);

  const constructorAnidado = await crearViajeRequest(baseUrl, {
    body: JSON.stringify({
      ...ubicaciones,
      origin: {
        ...ubicaciones.origin,
        constructor: { prototype: { polluted: true } }
      }
    })
  });
  assert.equal(constructorAnidado.status, 422);
  assert.equal(({}).polluted, undefined);

  const correoMalicioso = await fetch(`${baseUrl}/api/v1/identidad/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': correlationId },
    body: JSON.stringify({ email: "' OR 1=1 --", password: 'secreto123' })
  });
  assert.equal(correoMalicioso.status, 422);

  const busquedaMaliciosa = await fetch(
    `${baseUrl}/api/v1/conductores/disponibles/cercanos?latitude=-34.6037&longitude=-58.3816&radiusMeters=1%20OR%201%3D1`,
    { headers: headers(crearToken(pasajeroId, { roles: ['administrador'] })) }
  );
  assert.equal(busquedaMaliciosa.status, 422);

  const idConductor = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const perfil = await fetch(`${baseUrl}/api/v1/conductores/perfil`, {
    method: 'POST',
    headers: headers(crearToken(idConductor, { roles: ['chofer'] })),
    body: '{"licenseNumber":"LIC-123","licenseExpiresAt":"2030-01-01","__proto__":{"polluted":true}}'
  });
  assert.equal(perfil.status, 422);
  assert.equal(({}).polluted, undefined);
});

test('HTTP gestiona sesión con cookie HttpOnly, la restaura, autoriza rutas y cierra sesión', async (t) => {
  const baseUrl = await iniciarApp(t);
  const email = `cookie-${crypto.randomUUID()}@appurbe.test`;
  const registro = await fetch(`${baseUrl}/api/v1/identidad/registro`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      'idempotency-key': crypto.randomUUID()
    },
    body: JSON.stringify({
      name: 'Pasajero Cookie',
      email,
      password: 'secreto123',
      role: 'pasajero'
    })
  });
  assert.equal(registro.status, 201);
  const sesionRegistrada = await registro.json();
  const cookieRegistro = registro.headers.get('set-cookie');
  assert.ok(cookieRegistro);
  assert.match(cookieRegistro, /^appurbe_session=[^;]+/);
  assert.match(cookieRegistro, /HttpOnly/i);
  assert.match(cookieRegistro, /SameSite=Lax/i);
  assert.match(cookieRegistro, /Path=\//i);
  assert.equal(/;\s*Secure\b/i.test(cookieRegistro), false);

  const cookiePar = cookieRegistro.split(';')[0];

  const sinCookie = await fetch(`${baseUrl}/api/v1/identidad/sesion`, {
    headers: { 'x-correlation-id': correlationId }
  });
  assert.equal(sinCookie.status, 401);

  const cookieInvalida = await fetch(`${baseUrl}/api/v1/identidad/sesion`, {
    headers: {
      'x-correlation-id': correlationId,
      cookie: 'appurbe_session=token-invalido'
    }
  });
  assert.equal(cookieInvalida.status, 401);

  const usuarioDesconocido = await fetch(`${baseUrl}/api/v1/identidad/sesion`, {
    headers: {
      'x-correlation-id': correlationId,
      cookie: `appurbe_session=${crearToken(otroUsuarioId)}`
    }
  });
  assert.equal(usuarioDesconocido.status, 401);
  assert.match(usuarioDesconocido.headers.get('set-cookie') || '', /appurbe_session=;/);

  const sesionActual = await fetch(`${baseUrl}/api/v1/identidad/sesion`, {
    headers: {
      'x-correlation-id': correlationId,
      cookie: cookiePar
    }
  });
  assert.equal(sesionActual.status, 200);
  assert.deepEqual((await sesionActual.json()).user, sesionRegistrada.user);

  const estimacion = await fetch(`${baseUrl}/api/v1/tarifas/estimacion`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      'idempotency-key': crypto.randomUUID(),
      cookie: cookiePar
    },
    body: JSON.stringify(ubicaciones)
  });
  assert.equal(estimacion.status, 200);

  const viaje = await fetch(`${baseUrl}/api/v1/viajes`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      'idempotency-key': crypto.randomUUID(),
      cookie: cookiePar
    },
    body: JSON.stringify(ubicaciones)
  });
  assert.equal(viaje.status, 201);
  const viajeCreado = await viaje.json();

  const consultaViaje = await fetch(`${baseUrl}/api/v1/viajes/${viajeCreado.id}`, {
    headers: {
      'x-correlation-id': correlationId,
      cookie: cookiePar
    }
  });
  assert.equal(consultaViaje.status, 200);

  const login = await fetch(`${baseUrl}/api/v1/identidad/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-correlation-id': correlationId,
      'x-forwarded-proto': 'https'
    },
    body: JSON.stringify({ email, password: 'secreto123' })
  });
  assert.equal(login.status, 200);
  const cookieLoginHttps = login.headers.get('set-cookie');
  assert.match(cookieLoginHttps, /^appurbe_session=[^;]+/);
  assert.match(cookieLoginHttps, /HttpOnly/i);
  assert.match(cookieLoginHttps, /Secure/i);

  const logout = await fetch(`${baseUrl}/api/v1/identidad/logout`, {
    method: 'POST',
    headers: {
      'x-correlation-id': correlationId,
      cookie: cookiePar
    }
  });
  assert.equal(logout.status, 200);
  const cookieLogout = logout.headers.get('set-cookie');
  assert.match(cookieLogout, /^appurbe_session=;/);
  assert.match(cookieLogout, /Expires=Thu, 01 Jan 1970/i);
});
