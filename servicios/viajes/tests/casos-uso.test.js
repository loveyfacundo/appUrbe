const test = require('node:test');
const assert = require('node:assert/strict');
const { crearModuloViajes: crearModuloViajesBase } = require('../src/composicion');
const { crearCotizadorDePrueba } = require('../../tarifas/tests/cotizador-prueba');
const { ConflictoDeEstado, OperacionNoPermitida, RecursoNoEncontrado } = require('../src/dominio/errores/errores');
const { PoliticaCancelaciones } = require('../src/dominio/politica-cancelaciones');
const { Viaje, ESTADOS } = require('../src/dominio/entidades/viaje');
const { aplicarMigraciones } = require('../src/infra/db/aplicar-migraciones');
const { CobroSimulado } = require('../../pagos/src/cobro-simulado');
const { RepositorioPagosPostgres } = require('../../pagos/src/repositorio-pagos-postgres');

const pasajero = '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const otroUsuario = '8a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const idCorrelacion = '9a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
const base = {
  origen: { latitud: -34.6037, longitud: -58.3816, direccion: 'Obelisco, CABA' },
  destino: { latitud: -34.6158, longitud: -58.4333, direccion: 'Palermo, CABA' }
};

function crearModuloViajes(dependencias = {}) {
  return crearModuloViajesBase({
    ...dependencias,
    cotizador: dependencias.cotizador || crearCotizadorDePrueba()
  });
}

async function solicitar(modulo, claveIdempotencia = 'clave-1') {
  return modulo.casosUso.solicitar.ejecutar({
    pasajeroId: pasajero,
    ...base,
    claveIdempotencia,
    idCorrelacion
  });
}

test('solicitar es idempotente y publica TripRequested', async () => {
  const modulo = crearModuloViajes();
  const first = await solicitar(modulo);
  const second = await solicitar(modulo);
  assert.deepEqual(second, first);
  assert.equal(modulo.publicador.eventos.length, 1);
  assert.equal(modulo.publicador.eventos[0].eventType, 'TripRequested');
});

test('rechaza reutilizar idempotencia con payload diferente', async () => {
  const modulo = crearModuloViajes();
  await solicitar(modulo);
  await assert.rejects(() => modulo.casosUso.solicitar.ejecutar({
    pasajeroId: pasajero,
    ...base,
    destino: { ...base.destino, direccion: 'Retiro, CABA' },
    claveIdempotencia: 'clave-1',
    idCorrelacion
  }), ConflictoDeEstado);
});

test('solo el propietario puede consultar y cancelar un viaje', async () => {
  const modulo = crearModuloViajes();
  const viaje = await solicitar(modulo);
  await assert.rejects(() => modulo.casosUso.obtener.ejecutar({
    identificadorViaje: viaje.identificador,
    actor: { identificador: otroUsuario, roles: [] }
  }), OperacionNoPermitida);
  const cancelado = await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: viaje.identificador,
    actor: { identificador: pasajero, roles: [] },
    motivo: 'Cambio de planes',
    claveIdempotencia: 'cancel-1',
    idCorrelacion
  });
  assert.equal(cancelado.estado, 'CANCELLED_BY_PASSENGER');
  assert.equal(cancelado.cancelacion.penalidadArs, 0);
  assert.equal(modulo.publicador.eventos[1].eventType, 'TripCancelled');
  assert.equal(modulo.publicador.eventos[1].payload.status, 'CANCELLED_BY_PASSENGER');
  assert.equal(modulo.publicador.eventos[1].payload.reason, 'Cambio de planes');
});

test('la cancelación exige un motivo válido también fuera del controlador HTTP', async () => {
  const modulo = crearModuloViajes();
  const viaje = await solicitar(modulo);
  await assert.rejects(
    () => modulo.casosUso.cancelar.ejecutar({
      identificadorViaje: viaje.identificador,
      actor: { identificador: pasajero, roles: [] },
      motivo: ' ',
      claveIdempotencia: 'cancel-invalid-reason',
      idCorrelacion
    }),
    (error) => error.name === 'ErrorDeValidacion'
  );
});

test('devuelve not found para un viaje inexistente', async () => {
  const modulo = crearModuloViajes();
  await assert.rejects(() => modulo.casosUso.obtener.ejecutar({
    identificadorViaje: '7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a',
    actor: { identificador: pasajero, roles: [] }
  }), RecursoNoEncontrado);
});

function crearViaje(estado, conductorId = null) {
  return new Viaje({
    identificador: crypto.randomUUID(),
    pasajeroId: pasajero,
    conductorId,
    origen: base.origen,
    destino: base.destino,
    estado
  });
}

test('la política de pasajero rechaza estados inválidos y calcula penalidad tras la llegada', () => {
  const politica = new PoliticaCancelaciones({ penalidadPasajeroAlLlegarArs: 2300 });
  const actor = { identificador: pasajero, roles: ['pasajero'] };
  for (const estado of [ESTADOS.SOLICITADO, ESTADOS.DESPACHANDO]) {
    const decision = politica.resolver({ viaje: crearViaje(estado), actor });
    assert.equal(decision.estadoFinal, ESTADOS.CANCELADO_PASAJERO);
    assert.equal(decision.penalidadArs, 0);
  }

  const asignado = politica.resolver({
    viaje: crearViaje(ESTADOS.ASIGNADO, otroUsuario),
    actor
  });
  assert.equal(asignado.estadoFinal, ESTADOS.CANCELADO_PASAJERO);
  assert.equal(asignado.penalidadArs, 0);

  const enCamino = politica.resolver({
    viaje: crearViaje(ESTADOS.EN_CAMINO, otroUsuario),
    actor
  });
  assert.equal(enCamino.penalidadArs, 0);

  const llegada = politica.resolver({
    viaje: crearViaje(ESTADOS.EN_ORIGEN, otroUsuario),
    actor
  });
  assert.equal(llegada.penalidadArs, 2300);
  for (const estado of [
    ESTADOS.EN_CURSO,
    ESTADOS.FINALIZADO,
    ESTADOS.SIN_CONDUCTOR,
    ESTADOS.CANCELADO,
    ESTADOS.CANCELADO_PASAJERO
  ]) {
    assert.throws(
      () => politica.resolver({ viaje: crearViaje(estado, otroUsuario), actor }),
      ConflictoDeEstado
    );
  }
});

test('solo el chofer asignado u operador autorizado cancela en sus estados permitidos', () => {
  const politica = new PoliticaCancelaciones();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const conductor = { identificador: conductorId, roles: ['chofer'] };
  for (const estado of [ESTADOS.ASIGNADO, ESTADOS.EN_CAMINO, ESTADOS.EN_ORIGEN, ESTADOS.EN_CURSO]) {
    assert.equal(
      politica.resolver({
        viaje: crearViaje(estado, conductorId),
        actor: conductor
      }).estadoFinal,
      ESTADOS.CANCELADO_CHOFER
    );
  }
  assert.throws(
    () => politica.resolver({
      viaje: crearViaje(ESTADOS.ASIGNADO, conductorId),
      actor: { identificador: otroUsuario, roles: ['chofer'] }
    }),
    OperacionNoPermitida
  );
  assert.throws(
    () => politica.resolver({
      viaje: crearViaje(ESTADOS.SOLICITADO),
      actor: { identificador: otroUsuario, roles: ['operador'] }
    }),
    OperacionNoPermitida
  );
  assert.equal(
    politica.resolver({
      viaje: crearViaje(ESTADOS.EN_CURSO, conductorId),
      actor: {
        identificador: otroUsuario,
        roles: ['operador'],
        permisos: ['trips:cancel']
      }
    }).estadoFinal,
    ESTADOS.CANCELADO_OPERADOR
  );
  const operador = {
    identificador: otroUsuario,
    roles: ['operador'],
    permisos: ['trips:cancel']
  };
  for (const estado of [
    ESTADOS.SOLICITADO,
    ESTADOS.DESPACHANDO,
    ESTADOS.ASIGNADO,
    ESTADOS.EN_CAMINO,
    ESTADOS.EN_ORIGEN,
    ESTADOS.EN_CURSO
  ]) {
    assert.equal(
      politica.resolver({
        viaje: crearViaje(estado, conductorId),
        actor: operador
      }).estadoFinal,
      ESTADOS.CANCELADO_OPERADOR
    );
  }
  for (const estado of [
    ESTADOS.FINALIZADO,
    ESTADOS.SIN_CONDUCTOR,
    ESTADOS.CANCELADO_CHOFER,
    ESTADOS.CANCELADO_OPERADOR
  ]) {
    assert.throws(
      () => politica.resolver({ viaje: crearViaje(estado, conductorId), actor: operador }),
      ConflictoDeEstado
    );
  }
});

test('el límite bloquea solicitudes y asignaciones, pero permite resolver un viaje activo', async () => {
  const politicaCancelaciones = new PoliticaCancelaciones({
    limiteCancelaciones: 1,
    periodoCancelacionesMs: 60_000,
    bloqueoCancelacionesMs: 60_000,
    penalidadPasajeroAlLlegarArs: 750
  });
  const modulo = crearModuloViajes({ politicaCancelaciones });
  const primerViaje = await solicitar(modulo, 'limite-1');
  await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: primerViaje.identificador,
    actor: { identificador: pasajero, roles: ['pasajero'] },
    motivo: 'Cambio inicial',
    claveIdempotencia: 'limite-cancel-1',
    idCorrelacion
  });

  const viajeActivo = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId: otroUsuario,
    ...base,
    claveIdempotencia: 'limite-2',
    idCorrelacion
  });
  await modulo.repositorio.asignarConductor({
    identificadorViaje: viajeActivo.identificador,
    conductorId: pasajero
  });
  await assert.rejects(
    () => modulo.casosUso.cancelar.ejecutar({
      identificadorViaje: viajeActivo.identificador,
      actor: { identificador: pasajero, roles: ['chofer'] },
      motivo: 'Excede límite',
      claveIdempotencia: 'limite-cancel-2',
      idCorrelacion
    }),
    (error) => error instanceof ConflictoDeEstado && /bloqueado.*hasta/.test(error.message)
  );
  await assert.rejects(
    () => solicitar(modulo, 'limite-3'),
    (error) => error instanceof ConflictoDeEstado && /bloqueado.*hasta/.test(error.message)
  );
  const viajePendiente = await modulo.casosUso.solicitar.ejecutar({
    pasajeroId: otroUsuario,
    ...base,
    claveIdempotencia: 'limite-4',
    idCorrelacion
  });
  await assert.rejects(
    () => modulo.repositorio.asignarConductor({
      identificadorViaje: viajePendiente.identificador,
      conductorId: pasajero
    }),
    (error) => error instanceof ConflictoDeEstado
  );

  const cancelacionActiva = await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: viajeActivo.identificador,
    actor: { identificador: pasajero, roles: ['chofer'] },
    motivo: 'Resolver viaje ya iniciado',
    claveIdempotencia: 'limite-cancel-activo',
    idCorrelacion
  });
  assert.equal(cancelacionActiva.estado, ESTADOS.CANCELADO_CHOFER);
  assert.equal(cancelacionActiva.cancelacion.penalidadArs, 0);
});

test('cancelar mientras el chofer está en camino registra el estado y no cobra penalidad', async () => {
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3450
  });
  const modulo = crearModuloViajes({ politicaCancelaciones });
  const viaje = await solicitar(modulo, 'cancel-before-arrival');
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  await modulo.repositorio.asignarConductor({
    identificadorViaje: viaje.identificador,
    conductorId
  });
  await modulo.repositorio.actualizarEstadoOperativo({
    identificadorViaje: viaje.identificador,
    actorId: conductorId,
    estado: ESTADOS.EN_CAMINO
  });

  const cancelacion = await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: viaje.identificador,
    actor: { identificador: pasajero, roles: ['pasajero'] },
    motivo: 'Cancelación antes de la llegada',
    claveIdempotencia: 'cancel-before-arrival-once',
    idCorrelacion
  });
  assert.equal(cancelacion.estado, ESTADOS.CANCELADO_PASAJERO);
  assert.equal(cancelacion.cancelacion.estadoAnterior, ESTADOS.EN_CAMINO);
  assert.equal(cancelacion.cancelacion.penalidadArs, 0);
});

test('la penalidad configurada se aplica tras llegada y el reintento idempotente no duplica el efecto', async () => {
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: 3450
  });
  const modulo = crearModuloViajes({ politicaCancelaciones });
  const viaje = await solicitar(modulo, 'fee-trip');
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  await modulo.repositorio.asignarConductor({
    identificadorViaje: viaje.identificador,
    conductorId
  });
  await modulo.repositorio.actualizarEstadoOperativo({
    identificadorViaje: viaje.identificador,
    actorId: conductorId,
    estado: ESTADOS.EN_CAMINO
  });
  await modulo.repositorio.actualizarEstadoOperativo({
    identificadorViaje: viaje.identificador,
    actorId: conductorId,
    estado: ESTADOS.EN_ORIGEN
  });
  const solicitud = {
    identificadorViaje: viaje.identificador,
    actor: { identificador: pasajero, roles: ['pasajero'] },
    motivo: 'Llegó el chofer',
    claveIdempotencia: 'penalty-once',
    idCorrelacion
  };
  const primera = await modulo.casosUso.cancelar.ejecutar(solicitud);
  const repetida = await modulo.casosUso.cancelar.ejecutar(solicitud);
  assert.equal(primera.cancelacion.penalidadArs, 3450);
  assert.deepEqual(repetida, primera);
  assert.equal(modulo.publicador.eventos.filter((evento) =>
    evento.eventType === 'TripCancelled').length, 1);
});

test('completar un viaje con la misma clave no duplica cobro ni eventos externos', async () => {
  const modulo = crearModuloViajes();
  const viaje = await solicitar(modulo, 'idempotencia-finalizacion');
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const actor = { identificador: conductorId, roles: ['conductor'] };

  await modulo.casosUso.aceptarAsignacion.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    claveIdempotencia: 'idempotencia-asignacion',
    idCorrelacion
  });
  await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_CAMINO,
    claveIdempotencia: 'camino-idempotencia',
    idCorrelacion
  });
  await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_ORIGEN,
    claveIdempotencia: 'idempotencia-llegada',
    idCorrelacion
  });
  const inicio = await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_CURSO,
    claveIdempotencia: 'idempotencia-inicio',
    idCorrelacion
  });
  const inicioRepetido = await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_CURSO,
    claveIdempotencia: 'idempotencia-inicio',
    idCorrelacion
  });
  assert.deepEqual(inicioRepetido, inicio);

  const datosFinalizacion = {
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.FINALIZADO,
    distanciaRealKm: 0,
    tiempoRealMin: 0,
    claveIdempotencia: 'idempotencia-cobro',
    idCorrelacion
  };
  const finalizado = await modulo.casosUso.actualizarEstado.ejecutar(datosFinalizacion);
  const finalizacionRepetida = await modulo.casosUso.actualizarEstado.ejecutar(datosFinalizacion);

  assert.deepEqual(finalizacionRepetida, finalizado);
  assert.equal(finalizado.estado, ESTADOS.FINALIZADO);
  assert.equal(finalizado.montoFinal, 3100);
  assert.equal(modulo.casosUso.actualizarEstado.cobroSimulado.cobros.size, 1);
  for (const evento of ['TripRequested', 'DriverAssigned', 'TripStarted', 'TripCompleted']) {
    assert.equal(
      modulo.publicador.eventos.filter((publicacion) => publicacion.eventType === evento).length,
      1,
      `${evento} debe publicarse una sola vez`
    );
  }
});

test('completar sin métricas GPS usa distancia y duración de la ruta estimada', async () => {
  const modulo = crearModuloViajes({
    cotizador: crearCotizadorDePrueba({ distanceKm: 10, durationMinutes: 20 })
  });
  const viaje = await solicitar(modulo, 'finalizacion-sin-gps');
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const actor = { identificador: conductorId, roles: ['chofer'] };

  await modulo.casosUso.aceptarAsignacion.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    claveIdempotencia: 'asignacion-sin-gps',
    idCorrelacion
  });
  await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_CAMINO,
    claveIdempotencia: 'camino-sin-gps',
    idCorrelacion
  });
  await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_ORIGEN,
    claveIdempotencia: 'llegada-sin-gps',
    idCorrelacion
  });
  await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.EN_CURSO,
    claveIdempotencia: 'inicio-sin-gps',
    idCorrelacion
  });
  const finalizado = await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: viaje.identificador,
    actor,
    estado: ESTADOS.FINALIZADO,
    claveIdempotencia: 'finalizacion-sin-gps',
    idCorrelacion
  });

  assert.equal(finalizado.montoFinal, 3100);
});

test('completar sin monto estimado calcula tarifa según distancia y duración reales', async () => {
  const modulo = crearModuloViajes();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  const actor = { identificador: conductorId, roles: ['chofer'] };
  const creado = await solicitar(modulo, 'sin-estimado');
  const entidad = await modulo.repositorio.buscarPorId(creado.identificador);
  entidad.montoEstimado = null;
  entidad.despachar().asignar(conductorId)
    .marcarEnCamino(conductorId)
    .llegarAlOrigen(conductorId)
    .iniciarEnCurso(conductorId);
  await modulo.repositorio.guardar(entidad);

  const finalizado = await modulo.casosUso.actualizarEstado.ejecutar({
    identificadorViaje: creado.identificador,
    actor,
    estado: ESTADOS.FINALIZADO,
    distanciaRealKm: 0,
    tiempoRealMin: 0,
    claveIdempotencia: 'finalizacion-sin-estimado',
    idCorrelacion
  });

  assert.equal(finalizado.montoFinal, 500);
});

test('un reintento completa el cobro persistente si el primer intento falla después de finalizar', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const cobroPersistente = new CobroSimulado({
    repositorio: new RepositorioPagosPostgres({ pool })
  });
  let fallarPrimerCobro = true;
  const cobroConFalloTransitorio = {
    capturar: async (datos) => {
      if (fallarPrimerCobro) {
        fallarPrimerCobro = false;
        throw new Error('Fallo transitorio del simulador de pagos');
      }
      return cobroPersistente.capturar(datos);
    }
  };
  const modulo = crearModuloViajes({
    pool,
    cotizador: crearCotizadorDePrueba({ distanceKm: 0, durationMinutes: 0 }),
    cobroSimulado: cobroConFalloTransitorio
  });
  const identificadorViaje = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  const claveSolicitud = crypto.randomUUID();
  const claveAsignacion = crypto.randomUUID();
  const claveCamino = crypto.randomUUID();
  const claveLlegada = crypto.randomUUID();
  const claveInicio = crypto.randomUUID();
  const claveFinalizacion = crypto.randomUUID();
  const clavesIdempotencia = [
    `${pasajero}:${claveSolicitud}`,
    `${conductorId}:${claveAsignacion}`,
    `${conductorId}:${claveCamino}`,
    `${conductorId}:${claveLlegada}`,
    `${conductorId}:${claveInicio}`,
    `${conductorId}:${claveFinalizacion}`,
    `${conductorId}:${claveFinalizacion}:payment`
  ];
  const actor = { identificador: conductorId, roles: ['chofer'] };
  let viajeCreado = false;

  try {
    await aplicarMigraciones(pool);
    const viaje = await modulo.casosUso.solicitar.ejecutar({
      pasajeroId: pasajero,
      ...base,
      claveIdempotencia: claveSolicitud,
      idCorrelacion
    });
    viajeCreado = true;
    await modulo.casosUso.aceptarAsignacion.ejecutar({
      identificadorViaje: viaje.identificador,
      actor,
      claveIdempotencia: claveAsignacion,
      idCorrelacion
    });
    await modulo.casosUso.actualizarEstado.ejecutar({
      identificadorViaje: viaje.identificador,
      actor,
      estado: ESTADOS.EN_CAMINO,
      claveIdempotencia: claveCamino,
      idCorrelacion
    });
    await modulo.casosUso.actualizarEstado.ejecutar({
      identificadorViaje: viaje.identificador,
      actor,
      estado: ESTADOS.EN_ORIGEN,
      claveIdempotencia: claveLlegada,
      idCorrelacion
    });
    await modulo.casosUso.actualizarEstado.ejecutar({
      identificadorViaje: viaje.identificador,
      actor,
      estado: ESTADOS.EN_CURSO,
      claveIdempotencia: claveInicio,
      idCorrelacion
    });

    const finalizacion = {
      identificadorViaje: viaje.identificador,
      actor,
      estado: ESTADOS.FINALIZADO,
      distanciaRealKm: 0,
      tiempoRealMin: 0,
      claveIdempotencia: claveFinalizacion,
      idCorrelacion
    };
    await assert.rejects(
      () => modulo.casosUso.actualizarEstado.ejecutar(finalizacion),
      /Fallo transitorio del simulador/
    );
    const repetida = await modulo.casosUso.actualizarEstado.ejecutar(finalizacion);
    assert.equal(repetida.estado, ESTADOS.FINALIZADO);
    assert.equal((await pool.query(
      'SELECT COUNT(*)::integer AS total FROM pagos WHERE viaje_id = $1',
      [viaje.identificador]
    )).rows[0].total, 1);
    const evento = await pool.query(
      `SELECT payload
         FROM eventos_outbox
        WHERE payload->>'tripId' = $1 AND event_type = 'TripCompleted'`,
      [viaje.identificador]
    );
    assert.equal(evento.rowCount, 1);
    assert.equal(evento.rows[0].payload.finalAmount, 500);
  } finally {
    if (viajeCreado) {
      await pool.query(
        'DELETE FROM idempotencia WHERE clave = ANY($1::varchar[])',
        [clavesIdempotencia]
      );
      await pool.query(
        'DELETE FROM pagos WHERE viaje_id = $1',
        [identificadorViaje]
      );
      await pool.query(
        `DELETE FROM eventos_outbox WHERE payload->>'tripId' = $1`,
        [identificadorViaje]
      );
      await pool.query(
        'DELETE FROM historial_estados_viaje WHERE viaje_id = $1',
        [identificadorViaje]
      );
      await pool.query('DELETE FROM viajes WHERE id = $1', [identificadorViaje]);
    }
    await pool.end();
  }
});

test('el límite de cancelaciones usa una ventana móvil', async () => {
  const politicaCancelaciones = new PoliticaCancelaciones({
    limiteCancelaciones: 1,
    periodoCancelacionesMs: 5,
    bloqueoCancelacionesMs: 1000
  });
  const modulo = crearModuloViajes({ politicaCancelaciones });
  const primera = await solicitar(modulo, 'ventana-1');
  await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: primera.identificador,
    actor: { identificador: pasajero, roles: ['pasajero'] },
    motivo: 'Primera cancelación',
    claveIdempotencia: 'ventana-cancel-1',
    idCorrelacion
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const segunda = await solicitar(modulo, 'ventana-2');
  const cancelacion = await modulo.casosUso.cancelar.ejecutar({
    identificadorViaje: segunda.identificador,
    actor: { identificador: pasajero, roles: ['pasajero'] },
    motivo: 'Fuera de la ventana',
    claveIdempotencia: 'ventana-cancel-2',
    idCorrelacion
  });
  assert.equal(cancelacion.estado, ESTADOS.CANCELADO_PASAJERO);
});
