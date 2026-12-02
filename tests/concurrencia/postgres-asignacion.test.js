const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { crearPoolPrueba, crearViaje, limpiarViajes, aplicarMigraciones } = require('./postgres-helpers');
const { RepositorioViajesPostgres } = require('../../servicios/viajes/src/infra/db/repositorio-viajes-postgres');
const { RepositorioOfertasPostgres } = require('../../servicios/asignacion/src/repositorio-ofertas-postgres');
const { GestorOfertas } = require('../../servicios/asignacion/src/gestionar-ofertas');
const { ConflictoDeEstado } = require('../../servicios/viajes/src/dominio/errores/errores');

test('50 aceptaciones simultáneas producen exactamente un ganador', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorio = new RepositorioViajesPostgres({ pool });
  const identificadorViaje = crypto.randomUUID();
  const conductorIds = Array.from({ length: 50 }, () => crypto.randomUUID());
  let viajeCreado = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje);
    viajeCreado = true;

    const resultados = await Promise.allSettled(conductorIds.map((conductorId) =>
      repositorio.asignarConductor({
        identificadorViaje,
        conductorId
      })
    ));
    const ganadores = resultados.filter((resultado) => resultado.status === 'fulfilled');
    const perdedores = resultados.filter((resultado) => resultado.status === 'rejected');
    assert.equal(ganadores.length, 1);
    assert.equal(perdedores.length, 49);
    perdedores.forEach((resultado) => assert.ok(resultado.reason instanceof ConflictoDeEstado));
    assert.equal(
      (await pool.query(
        'SELECT conductor_id FROM viajes WHERE id = $1',
        [identificadorViaje]
      )).rows[0].conductor_id,
      ganadores[0].value.conductorId
    );
  } finally {
    try {
      if (viajeCreado) {
        await limpiarViajes(pool, [identificadorViaje], conductorIds);
      }
    } finally {
      await pool.end();
    }
  }
});

test('cancelación y aceptación concurrentes dejan un único resultado válido', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorio = new RepositorioViajesPostgres({ pool });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  let viajeCreado = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje, pasajeroId);
    viajeCreado = true;
    const resultados = await Promise.allSettled([
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Cancelación concurrente'
      }),
      repositorio.asignarConductor({ identificadorViaje, conductorId })
    ]);
    const ganadores = resultados.filter((resultado) => resultado.status === 'fulfilled');
    const perdedores = resultados.filter((resultado) => resultado.status === 'rejected');
    assert.equal(ganadores.length, 1);
    assert.equal(perdedores.length, 1);
    assert.ok(perdedores[0].reason instanceof ConflictoDeEstado);

    const final = (await pool.query(
      'SELECT estado, conductor_id FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    if (final.estado === 'CANCELLED_BY_PASSENGER') {
      assert.equal(final.conductor_id, null);
    } else {
      assert.equal(final.estado, 'ASSIGNED');
      assert.equal(final.conductor_id, conductorId);
    }
  } finally {
    try {
      if (viajeCreado) await limpiarViajes(pool, [identificadorViaje], [pasajeroId, conductorId]);
    } finally {
      await pool.end();
    }
  }
});

test('el despacho no sobrescribe una cancelación concurrente', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorio = new RepositorioViajesPostgres({ pool });
  const identificadorViaje = crypto.randomUUID();
  const pasajeroId = crypto.randomUUID();
  let viajeCreado = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje, pasajeroId);
    viajeCreado = true;

    await Promise.all([
      repositorio.iniciarDespacho(identificadorViaje),
      repositorio.cancelarViaje({
        identificadorViaje,
        actor: { identificador: pasajeroId, roles: ['pasajero'] },
        motivo: 'Cancelación durante la búsqueda de conductores'
      })
    ]);

    const final = (await pool.query(
      'SELECT estado, conductor_id FROM viajes WHERE id = $1',
      [identificadorViaje]
    )).rows[0];
    assert.equal(final.estado, 'CANCELLED_BY_PASSENGER');
    assert.equal(final.conductor_id, null);
  } finally {
    try {
      if (viajeCreado) await limpiarViajes(pool, [identificadorViaje], [pasajeroId]);
    } finally {
      await pool.end();
    }
  }
});

test('un conductor con un viaje activo no puede aceptar otro', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorio = new RepositorioViajesPostgres({ pool });
  const viajeActivo = crypto.randomUUID();
  const segundoViaje = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  let viajesCreados = false;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, viajeActivo);
    await crearViaje(pool, segundoViaje);
    viajesCreados = true;
    await repositorio.asignarConductor({
      identificadorViaje: viajeActivo,
      conductorId
    });
    await assert.rejects(
      () => repositorio.asignarConductor({
        identificadorViaje: segundoViaje,
        conductorId
      }),
      (error) => error instanceof ConflictoDeEstado &&
        error.message === 'El conductor ya tiene un viaje activo'
    );
  } finally {
    try {
      if (viajesCreados) await limpiarViajes(pool, [viajeActivo, segundoViaje], [conductorId]);
    } finally {
      await pool.end();
    }
  }
});

test('las ofertas persisten, se recuperan y se aceptan junto con la asignación', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const pool = crearPoolPrueba();
  const repositorioViajes = new RepositorioViajesPostgres({ pool });
  const repositorioOfertas = new RepositorioOfertasPostgres({ pool });
  const identificadorViaje = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  const candidatos = [
    { id: conductorId, distanceMeters: 120 },
    { id: crypto.randomUUID(), distanceMeters: 250 }
  ];
  let viajeCreado = false;
  let gestor;
  try {
    await aplicarMigraciones(pool);
    await crearViaje(pool, identificadorViaje);
    viajeCreado = true;
    await repositorioViajes.iniciarDespacho(identificadorViaje);
    await repositorioOfertas.crear({
      identificadorViaje,
      candidatos,
      ttlMs: 30000
    });

    const repositorioTrasReinicio = new RepositorioOfertasPostgres({ pool });
    const recuperada = await repositorioTrasReinicio.obtener(identificadorViaje);
    assert.equal(recuperada.estado, 'ACTIVE');
    assert.deepEqual(recuperada.candidatos, candidatos);
    assert.equal(recuperada.indice, 0);

    const temporizadores = [];
    gestor = new GestorOfertas({
      repositorioViajes,
      repositorioOfertas: repositorioTrasReinicio,
      temporizador: (callback, delay) => {
        const temporizador = { callback, delay };
        temporizadores.push(temporizador);
        return temporizador;
      },
      cancelarTemporizador: () => {}
    });
    await gestor.iniciarProcesador();
    assert.equal(temporizadores.length, 1);
    assert.ok(temporizadores[0].delay > 0 && temporizadores[0].delay <= 30000);

    await repositorioViajes.asignarConductor({
      identificadorViaje,
      conductorId,
      requiereOferta: true
    });
    assert.equal(
      (await repositorioTrasReinicio.obtener(identificadorViaje)).estado,
      'ACCEPTED'
    );
    assert.equal(
      (await repositorioViajes.buscarPorId(identificadorViaje)).conductorId,
      conductorId
    );
  } finally {
    gestor?.cerrar();
    try {
      if (viajeCreado) await limpiarViajes(pool, [identificadorViaje], [conductorId]);
    } finally {
      await pool.end();
    }
  }
});
