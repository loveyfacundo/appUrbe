const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { crearPoolPrueba, crearViaje, limpiarViajes, aplicarMigraciones } = require('./postgres-helpers');
const { RepositorioViajesPostgres } = require('../../servicios/viajes/src/infra/db/repositorio-viajes-postgres');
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
