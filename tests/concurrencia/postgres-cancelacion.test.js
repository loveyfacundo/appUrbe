const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { crearPoolPrueba, crearViaje, limpiarViajes, aplicarMigraciones } = require('./postgres-helpers');
const { RepositorioViajesPostgres } = require('../../servicios/viajes/src/infra/db/repositorio-viajes-postgres');
const { ConflictoDeEstado } = require('../../servicios/viajes/src/dominio/errores/errores');
const { PoliticaCancelaciones } = require('../../servicios/viajes/src/dominio/politica-cancelaciones');
const { ESTADOS } = require('../../servicios/viajes/src/dominio/entidades/viaje');
const { restablecerIntentosCancelacion } = require('../../scripts/resetear-intentos-cancelacion-demo');

test('50 solicitudes concurrentes de cancelación y llegada conservan un estado final válido', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3145
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  const clavesIdempotencia = [];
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

    const crearMetadataIdempotencia = (actorId, huella) => {
      const clave = `${actorId}:${crypto.randomUUID()}`;
      clavesIdempotencia.push(clave);
      return { clave, huella, tiempoVidaMs: 86400000 };
    };
    const acciones = [
      ...Array.from({ length: 25 }, () => repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Cancelación concurrente',
        politicaCancelaciones,
        idempotencia: crearMetadataIdempotencia(
          pasajeroId,
          JSON.stringify({ identificadorViaje, motivo: 'Cancelación concurrente' })
        )
      })),
      ...Array.from({ length: 25 }, () => repositorio.actualizarEstadoOperativo({
        identificadorViaje,
        actorId: conductorId,
        estado: ESTADOS.EN_ORIGEN,
        idempotencia: crearMetadataIdempotencia(
          conductorId,
          JSON.stringify({ identificadorViaje, estado: ESTADOS.EN_ORIGEN })
        )
      }))
    ];
    const resultados = await Promise.allSettled(acciones);
    const exitosos = resultados.filter((resultado) => resultado.status === 'fulfilled');
    const fallidos = resultados.filter((resultado) => resultado.status === 'rejected');
    assert.ok(exitosos.length >= 1 && exitosos.length <= 2);
    assert.equal(fallidos.length, 50 - exitosos.length);
    fallidos.forEach((resultado) => {
      assert.ok(resultado.reason instanceof ConflictoDeEstado);
    });

    const final = (await pool.query(
      'SELECT estado, conductor_id FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    const historial = (await pool.query(
      `SELECT estado, estado_previo, penalidad_ars
         FROM historial_estados_viaje
        WHERE viaje_id = $1
          AND estado IN ('DRIVER_ARRIVED', 'CANCELLED_BY_PASSENGER')
        ORDER BY ocurrido_en`,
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

test('cancelación y llegada concurrentes calculan penalidad según el orden que gana', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3145
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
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
    const resultados = await Promise.allSettled([
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Cancelación contra llegada',
        politicaCancelaciones
      }),
      repositorio.actualizarEstadoOperativo({
        identificadorViaje,
        actorId: conductorId,
        estado: ESTADOS.EN_ORIGEN
      })
    ]);
    const cancelacion = resultados[0];
    const llegada = resultados[1];
    const final = (await pool.query(
      'SELECT estado FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    const historial = (await pool.query(
      `SELECT estado, estado_previo, motivo, penalidad_ars
         FROM historial_estados_viaje
        WHERE viaje_id = $1 AND estado = 'CANCELLED_BY_PASSENGER'`,
      [identificadorViaje]
    )).rows[0];

    assert.equal(cancelacion.status, 'fulfilled');
    assert.equal(final.estado, 'CANCELLED_BY_PASSENGER');
    assert.equal(historial.motivo, 'Cancelación contra llegada');
    if (llegada.status === 'rejected') {
      assert.ok(llegada.reason instanceof ConflictoDeEstado);
      assert.equal(historial.estado_previo, 'DRIVER_ARRIVING');
      assert.equal(historial.penalidad_ars, 0);
    } else {
      assert.equal(historial.estado_previo, 'DRIVER_ARRIVED');
      assert.equal(historial.penalidad_ars, 3145);
    }
  } finally {
    try {
      if (viajeCreado) {
        await limpiarViajes(pool, [identificadorViaje], [pasajeroId, conductorId]);
      }
    } finally {
      await pool.end();
    }
  }
});

test('el pago simulado de una penalidad queda persistido e idempotente en PostgreSQL', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  const identificadorViaje = crypto.randomUUID();
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3145
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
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
    await repositorio.actualizarEstadoOperativo({
      identificadorViaje,
      actorId: conductorId,
      estado: ESTADOS.EN_ORIGEN
    });
    const cancelado = await repositorio.cancelarViaje({
      identificadorViaje,
      actor: { identificador: pasajeroId, roles: ['pasajero'] },
      motivo: 'Cambio de planes',
      politicaCancelaciones
    });
    assert.equal(cancelado.cancelacion.penalidadArs, 3145);

    const pendientes = await repositorio.listarPenalidadesPasajero(pasajeroId);
    assert.equal(pendientes.length, 1);
    assert.equal(pendientes[0].status, 'PENDING');

    const pagada = await repositorio.pagarPenalidad({ identificadorViaje, pasajeroId });
    const reintento = await repositorio.pagarPenalidad({ identificadorViaje, pasajeroId });
    assert.equal(pagada.status, 'PAID');
    assert.ok(pagada.paidAt);
    assert.deepEqual(reintento, pagada);
    assert.equal((await repositorio.listarPenalidadesPasajero(pasajeroId))[0].status, 'PAID');
  } finally {
    try {
      if (viajeCreado) await limpiarViajes(pool, [identificadorViaje], [pasajeroId, conductorId]);
    } finally {
      await pool.end();
    }
  }
});

test('cancelación e inicio concurrentes dejan el viaje cancelado o iniciado, nunca ambos', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3145
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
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
    await repositorio.actualizarEstadoOperativo({
      identificadorViaje,
      actorId: conductorId,
      estado: ESTADOS.EN_ORIGEN
    });
    const resultados = await Promise.allSettled([
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Cancelación contra inicio',
        politicaCancelaciones
      }),
      repositorio.actualizarEstadoOperativo({
        identificadorViaje,
        actorId: conductorId,
        estado: ESTADOS.EN_CURSO
      })
    ]);
    const cancelacion = resultados[0];
    const inicio = resultados[1];
    const final = (await pool.query(
      'SELECT estado FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    const penalidades = (await pool.query(
      `SELECT penalidad_ars FROM historial_estados_viaje
        WHERE viaje_id = $1 AND estado = 'CANCELLED_BY_PASSENGER'`,
      [identificadorViaje]
    )).rows;

    if (cancelacion.status === 'fulfilled') {
      assert.equal(inicio.status, 'rejected');
      assert.ok(inicio.reason instanceof ConflictoDeEstado);
      assert.equal(final.estado, 'CANCELLED_BY_PASSENGER');
      assert.deepEqual(penalidades.map((fila) => fila.penalidad_ars), [3145]);
    } else {
      assert.ok(cancelacion.reason instanceof ConflictoDeEstado);
      assert.equal(inicio.status, 'fulfilled');
      assert.equal(final.estado, 'IN_PROGRESS');
      assert.deepEqual(penalidades, []);
    }
  } finally {
    try {
      if (viajeCreado) {
        await limpiarViajes(pool, [identificadorViaje], [pasajeroId, conductorId]);
      }
    } finally {
      await pool.end();
    }
  }
});

test('una cancelación concurrente con la misma clave persiste un solo efecto', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorio = new RepositorioViajesPostgres({ pool });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const clave = `cancel-concurrente:${crypto.randomUUID()}`;
  const idempotencia = {
    clave: `${pasajeroId}:${clave}`,
    huella: JSON.stringify({ identificadorViaje, motivo: 'Reintento simultáneo' }),
    tiempoVidaMs: 86400000
  };
  let viajeCreado = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje, pasajeroId);
    viajeCreado = true;
    const resultados = await Promise.all([
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Reintento simultáneo',
        idempotencia
      }),
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Reintento simultáneo',
        idempotencia
      })
    ]);
    assert.deepEqual(
      JSON.parse(JSON.stringify(resultados[0])),
      JSON.parse(JSON.stringify(resultados[1]))
    );
    const historial = await pool.query(
      `SELECT COUNT(*)::integer AS total
         FROM historial_estados_viaje
        WHERE viaje_id = $1 AND estado = 'CANCELLED_BY_PASSENGER'`,
      [identificadorViaje]
    );
    assert.equal(historial.rows[0].total, 1);
  } finally {
    try {
      await pool.query('DELETE FROM idempotencia WHERE clave = $1', [idempotencia.clave]);
      if (viajeCreado) {
        await limpiarViajes(pool, [identificadorViaje], [pasajeroId]);
      }
    } finally {
      await pool.end();
    }
  }
});

test('PostgreSQL bloquea el excedente y permite resolver una cancelación ya activa', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const politicaCancelaciones = new PoliticaCancelaciones({
    limiteCancelaciones: 1,
    periodoCancelacionesMs: 60000,
    bloqueoCancelacionesMs: 60000,
    penalidadPasajeroAlLlegarArs: 525
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const pasajeroId = crypto.randomUUID();
  const primerViaje = crypto.randomUUID();
  const segundoViaje = crypto.randomUUID();
  const viajePendiente = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  let viajesCreados = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, primerViaje, pasajeroId);
    await crearViaje(pool, segundoViaje, pasajeroId);
    await crearViaje(pool, viajePendiente, crypto.randomUUID());
    viajesCreados = true;
    await repositorio.cancelarViaje({
      identificadorViaje: primerViaje,
      actor: { identificador: pasajeroId, roles: ['pasajero'] },
      motivo: 'Primera cancelación',
      politicaCancelaciones
    });
    await repositorio.asignarConductor({
      identificadorViaje: segundoViaje,
      conductorId
    });
    await repositorio.actualizarEstadoOperativo({
      identificadorViaje: segundoViaje,
      actorId: conductorId,
      estado: ESTADOS.EN_CAMINO
    });
    await repositorio.actualizarEstadoOperativo({
      identificadorViaje: segundoViaje,
      actorId: conductorId,
      estado: ESTADOS.EN_ORIGEN
    });
    await assert.rejects(
      () => repositorio.cancelarViaje({
        identificadorViaje: segundoViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Excede límite',
        politicaCancelaciones
      }),
      (error) => error instanceof ConflictoDeEstado && /Límite de cancelaciones/.test(error.message)
    );
    const antesDeResolver = (await pool.query(
      'SELECT estado FROM viajes WHERE id = $1',
      [segundoViaje]
    )).rows[0];
    assert.equal(antesDeResolver.estado, 'DRIVER_ARRIVED');
    await assert.rejects(
      () => repositorio.guardar({
        identificador: crypto.randomUUID(),
        pasajeroId,
        conductorId: null,
        origen: { latitud: -34, longitud: -58, direccion: 'Origen' },
        destino: { latitud: -35, longitud: -59, direccion: 'Destino' },
        fechaProgramada: null,
        estado: 'REQUESTED',
        creadoEn: new Date().toISOString(),
        actualizadoEn: new Date().toISOString(),
        toJSON() {
          return {};
        }
      }),
      (error) => error instanceof ConflictoDeEstado
    );
    const canceladoActivo = await repositorio.cancelarViaje({
      identificadorViaje: segundoViaje,
      actor: { identificador: pasajeroId, roles: ['pasajero'] },
      motivo: 'Cancelar viaje activo durante bloqueo',
      politicaCancelaciones
    });
    assert.equal(canceladoActivo.estado, 'CANCELLED_BY_PASSENGER');
    assert.equal(canceladoActivo.cancelacion.penalidadArs, 525);
    await assert.rejects(
      () => repositorio.asignarConductor({
        identificadorViaje: viajePendiente,
        conductorId: pasajeroId
      }),
      (error) => error instanceof ConflictoDeEstado
    );
  } finally {
    try {
      if (viajesCreados) {
        await limpiarViajes(pool, [primerViaje, segundoViaje, viajePendiente], [
          pasajeroId,
          conductorId
        ]);
      }
    } finally {
      await pool.end();
    }
  }
});

test('reiniciar intentos quita el bloqueo sin borrar cancelaciones anteriores', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const politicaCancelaciones = new PoliticaCancelaciones({
    limiteCancelaciones: 1,
    periodoCancelacionesMs: 60000,
    bloqueoCancelacionesMs: 60000
  });
  const repositorio = new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const pasajeroId = crypto.randomUUID();
  const correo = `reset-${pasajeroId}@appurbe.test`;
  const viajeInicial = crypto.randomUUID();
  const viajeBloqueado = crypto.randomUUID();
  const viajePosterior = crypto.randomUUID();
  let usuarioCreado = false;
  let viajesCreados = false;
  try {
    await aplicarMigraciones(pool);
    await pool.query(
      `INSERT INTO usuarios (id, email, nombre, password_hash, rol)
       VALUES ($1, $2, 'Pasajero prueba', 'hash-prueba', 'pasajero')`,
      [pasajeroId, correo]
    );
    usuarioCreado = true;
    await Promise.all([
      crearViaje(pool, viajeInicial, pasajeroId),
      crearViaje(pool, viajeBloqueado, pasajeroId),
      crearViaje(pool, viajePosterior, pasajeroId)
    ]);
    viajesCreados = true;

    await repositorio.cancelarViaje({
      identificadorViaje: viajeInicial,
      actor: { identificador: pasajeroId, roles: ['pasajero'] },
      motivo: 'Cancelación previa al reinicio',
      politicaCancelaciones
    });
    await assert.rejects(
      () => repositorio.cancelarViaje({
        identificadorViaje: viajeBloqueado,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Excede límite',
        politicaCancelaciones
      }),
      (error) => error instanceof ConflictoDeEstado && /Límite de cancelaciones/.test(error.message)
    );

    await restablecerIntentosCancelacion(pool, correo);

    const cancelacionPosterior = await repositorio.cancelarViaje({
      identificadorViaje: viajePosterior,
      actor: { identificador: pasajeroId, roles: ['pasajero'] },
      motivo: 'Cancelación posterior al reinicio',
      politicaCancelaciones
    });
    assert.equal(cancelacionPosterior.estado, 'CANCELLED_BY_PASSENGER');

    const historial = await pool.query(
      `SELECT COUNT(*)::integer AS total
         FROM historial_estados_viaje
        WHERE actor_id = $1 AND estado = 'CANCELLED_BY_PASSENGER'`,
      [pasajeroId]
    );
    assert.equal(historial.rows[0].total, 2);
  } finally {
    try {
      if (viajesCreados) {
        await limpiarViajes(
          pool,
          [viajeInicial, viajeBloqueado, viajePosterior],
          [pasajeroId]
        );
      }
      if (usuarioCreado) {
        await pool.query('DELETE FROM usuarios WHERE id = $1', [pasajeroId]);
      }
    } finally {
      await pool.end();
    }
  }
});
