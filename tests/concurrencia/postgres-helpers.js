const crypto = require('node:crypto');
const { Pool } = require('pg');
const { aplicarMigraciones } = require('../../servicios/viajes/src/infra/db/aplicar-migraciones');
function datosViaje(identificadorViaje, pasajeroId = crypto.randomUUID()) {
  return [
    identificadorViaje,
    pasajeroId,
    JSON.stringify({ latitud: -34, longitud: -58, direccion: 'Origen' }),
    JSON.stringify({ latitud: -34.01, longitud: -58.01, direccion: 'Destino' })
  ];
}

async function crearViaje(pool, identificadorViaje, pasajeroId) {
  await pool.query(
    `INSERT INTO viajes
      (id, pasajero_id, origen, destino, estado, creado_en, actualizado_en)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, 'REQUESTED', NOW(), NOW())`,
    datosViaje(identificadorViaje, pasajeroId)
  );
}

async function limpiarViajes(pool, identificadores, usuarioIds = [], clavesIdempotencia = []) {
  if (clavesIdempotencia.length > 0) {
    await pool.query(
      'DELETE FROM idempotencia WHERE clave = ANY($1::varchar[])',
      [clavesIdempotencia]
    );
  }
  await pool.query(
    'DELETE FROM historial_estados_viaje WHERE viaje_id = ANY($1::uuid[])',
    [identificadores]
  );
  await pool.query(
    `DELETE FROM eventos_outbox
      WHERE payload->>'tripId' = ANY($1::text[])`,
    [identificadores]
  );
  await pool.query('DELETE FROM viajes WHERE id = ANY($1::uuid[])', [identificadores]);
  if (usuarioIds.length > 0) {
    await pool.query(
      'DELETE FROM bloqueos_cancelacion WHERE usuario_id = ANY($1::uuid[])',
      [usuarioIds]
    );
  }
}

function crearPoolPrueba() {
  return new Pool({ connectionString: process.env.TEST_DATABASE_URL });
}

module.exports = {
  crearPoolPrueba,
  crearViaje,
  limpiarViajes,
  aplicarMigraciones
};
