const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { crearPoolPrueba, crearViaje, limpiarViajes, aplicarMigraciones } = require('./postgres-helpers');
const { PoliticaCancelaciones } = require('../../servicios/viajes/src/dominio/politica-cancelaciones');
const { ESTADOS } = require('../../servicios/viajes/src/dominio/entidades/viaje');
const {
  crearModuloViajes,
  crearComposicionServidor
} = require('../../servicios/viajes/src/composicion');
const { crearServidor } = require('../../servicios/viajes/src/servidor');
const { crearToken } = require('../../servicios/identidad/src/servicio-identidad');

test('50 solicitudes HTTP concurrentes de cancelación y llegada conservan un estado final válido', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const secreto = 'clave-de-prueba-de-al-menos-32-caracteres';
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3145
  });
  const modulo = crearModuloViajes({ pool, politicaCancelaciones });
  const composicion = crearComposicionServidor({
    modulo,
    secret: secreto,
    verificadorPostgres: { verificar: async () => {} }
  });
  const servidor = crearServidor({
    composicion,
    secret: secreto
  });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  const repositorio = modulo.repositorio;
  const clavesIdempotencia = [];
  let http;
  let viajeCreado = false;

  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje, pasajeroId);
    viajeCreado = true;
    await repositorio.asignarConductor({ identificadorViaje, conductorId });
    await repositorio.actualizarEstadoOperativo({
      identificadorViaje,
      actorId: conductorId,
      estado: ESTADOS.EN_CAMINO
    });
    http = servidor.listen(0, '127.0.0.1');
    await new Promise((resolve) => http.once('listening', resolve));

    const baseUrl = `http://127.0.0.1:${http.address().port}`;
    const tokenPasajero = crearToken({
      sub: pasajeroId,
      roles: ['pasajero'],
      permissions: ['trips:cancel'],
      secret: secreto
    });
    const tokenConductor = crearToken({
      sub: conductorId,
      roles: ['chofer'],
      permissions: ['trips:accept'],
      secret: secreto
    });
    const crearAccion = (tipo) => {
      const actorId = tipo === 'cancelar' ? pasajeroId : conductorId;
      const clave = crypto.randomUUID();
      clavesIdempotencia.push(`${actorId}:${clave}`);
      return fetch(tipo === 'cancelar'
        ? `${baseUrl}/api/v1/viajes/${identificadorViaje}/cancelacion`
        : `${baseUrl}/api/v1/viajes/${identificadorViaje}/estado`, {
        method: tipo === 'cancelar' ? 'POST' : 'PATCH',
        headers: {
          authorization: `Bearer ${tipo === 'cancelar' ? tokenPasajero : tokenConductor}`,
          'content-type': 'application/json',
          'idempotency-key': clave,
          'x-correlation-id': crypto.randomUUID()
        },
        body: JSON.stringify(tipo === 'cancelar'
          ? { reason: 'Cancelación concurrente por HTTP' }
          : { status: ESTADOS.EN_ORIGEN })
      });
    };
    const respuestas = await Promise.all([
      ...Array.from({ length: 25 }, () => crearAccion('cancelar')),
      ...Array.from({ length: 25 }, () => crearAccion('llegar'))
    ]);
    const exitosas = respuestas.filter((respuesta) => respuesta.status === 200);
    const fallidas = respuestas.filter((respuesta) => respuesta.status === 409);
    const erroresValidacion = await Promise.all(
      respuestas.filter((respuesta) => respuesta.status === 422)
        .map((respuesta) => respuesta.clone().text())
    );
    assert.ok(
      exitosas.length >= 1 && exitosas.length <= 2,
      `Se esperaban 1 o 2 respuestas exitosas; se recibieron: ${respuestas.map((respuesta) => respuesta.status).join(', ')}. Errores 422: ${erroresValidacion.join(' | ')}`
    );
    assert.equal(fallidas.length, 50 - exitosas.length);

    const final = (await pool.query(
      'SELECT estado, conductor_id FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    const historial = (await pool.query(
      `SELECT estado, estado_previo, penalidad_ars
         FROM historial_estados_viaje
        WHERE viaje_id = $1
          AND estado IN ('DRIVER_ARRIVED', 'CANCELLED_BY_PASSENGER')`,
      [identificadorViaje]
    )).rows;
    const cancelaciones = historial.filter((fila) => fila.estado === 'CANCELLED_BY_PASSENGER');
    const llegadas = historial.filter((fila) => fila.estado === 'DRIVER_ARRIVED');
    assert.equal(final.estado, 'CANCELLED_BY_PASSENGER');
    assert.equal(final.conductor_id, conductorId);
    assert.equal(cancelaciones.length, 1);
    assert.ok(llegadas.length <= 1);
    if (cancelaciones[0].estado_previo === 'DRIVER_ARRIVING') {
      assert.equal(llegadas.length, 0);
      assert.equal(cancelaciones[0].penalidad_ars, 0);
    } else {
      assert.equal(cancelaciones[0].estado_previo, 'DRIVER_ARRIVED');
      assert.equal(llegadas.length, 1);
      assert.equal(cancelaciones[0].penalidad_ars, 3145);
    }
  } finally {
    try {
      if (http.listening) {
        await new Promise((resolve, reject) => {
          http.close((error) => error ? reject(error) : resolve());
        });
      }
      if (viajeCreado) {
        await limpiarViajes(
          pool,
          [identificadorViaje],
          [pasajeroId, conductorId],
          clavesIdempotencia
        );
      }
    } finally {
      await pool.end();
    }
  }
});
