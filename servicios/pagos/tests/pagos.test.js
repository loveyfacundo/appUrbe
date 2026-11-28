const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { CobroSimulado } = require('../src/cobro-simulado');
const { RepositorioPagosPostgres } = require('../src/repositorio-pagos-postgres');
const { aplicarMigraciones } = require('../../viajes/src/infra/db/aplicar-migraciones');
const { ConflictoDeEstado } = require('../../viajes/src/dominio/errores/errores');

test('un reintento idempotente no captura el cobro dos veces', async () => {
  const cobro = new CobroSimulado();
  const datos = {
    tripId: '7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a',
    passengerId: '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    amount: 1250,
    claveIdempotencia: '3a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765'
  };
  const primero = await cobro.capturar(datos);
  const segundo = await cobro.capturar(datos);
  assert.equal(primero.id, segundo.id);
  assert.equal((await cobro.buscarPorViaje(datos.tripId)).status, 'CAPTURED');
});

test('rechaza reutilizar la clave de cobro con otro monto', async () => {
  const cobro = new CobroSimulado();
  await cobro.capturar({
    tripId: '7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a',
    passengerId: '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    amount: 1250,
    claveIdempotencia: 'clave-cobro'
  });
  await assert.rejects(
    () => cobro.capturar({
      tripId: '7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a',
      passengerId: '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
      amount: 1300,
      claveIdempotencia: 'clave-cobro'
    }),
    ConflictoDeEstado
  );
});

test('PostgreSQL conserva un cobro idempotente tras recrear el servicio', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  const tripId = crypto.randomUUID();
  const passengerId = crypto.randomUUID();
  const claveIdempotencia = `${passengerId}:${crypto.randomUUID()}`;
  const datos = {
    tripId,
    passengerId,
    amount: 1250,
    currency: 'ARS',
    claveIdempotencia
  };
  try {
    await aplicarMigraciones(pool);
    const primero = await new CobroSimulado({
      repositorio: new RepositorioPagosPostgres({ pool })
    }).capturar(datos);
    const reintentoTrasReinicio = await new CobroSimulado({
      repositorio: new RepositorioPagosPostgres({ pool })
    }).capturar(datos);

    assert.deepEqual(reintentoTrasReinicio, primero);
    assert.equal((await pool.query(
      'SELECT COUNT(*)::integer AS total FROM pagos WHERE viaje_id = $1',
      [tripId]
    )).rows[0].total, 1);
    await assert.rejects(
      () => new CobroSimulado({
        repositorio: new RepositorioPagosPostgres({ pool })
      }).capturar({ ...datos, amount: 1300 }),
      ConflictoDeEstado
    );
  } finally {
    await pool.query('DELETE FROM idempotencia WHERE clave = $1', [claveIdempotencia]);
    await pool.query('DELETE FROM pagos WHERE viaje_id = $1', [tripId]);
    await pool.end();
  }
});
