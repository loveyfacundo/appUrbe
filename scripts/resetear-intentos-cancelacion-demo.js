const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { aplicarMigraciones } = require('../servicios/viajes/src/infra/db/aplicar-migraciones');

const CORREO_PASAJERO_DEMO = 'pasajero.demo@appurbe.test';

function cargarEntorno(ruta = path.resolve(__dirname, '..', '.env')) {
  if (!fs.existsSync(ruta)) return;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const entrada = linea.trim();
    if (!entrada || entrada.startsWith('#')) continue;
    const separador = entrada.indexOf('=');
    if (separador < 1) continue;
    const clave = entrada.slice(0, separador).trim();
    if (process.env[clave] !== undefined) continue;
    let valor = entrada.slice(separador + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) ||
        (valor.startsWith("'") && valor.endsWith("'"))) {
      valor = valor.slice(1, -1);
    }
    process.env[clave] = valor;
  }
}

function conexionPostgres() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const usuario = encodeURIComponent(process.env.POSTGRES_USER || 'appurbe');
  const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'AppUrbe2026');
  const database = encodeURIComponent(process.env.POSTGRES_DB || 'appurbe');
  const puerto = process.env.POSTGRES_PORT || '55432';
  return `postgresql://${usuario}:${password}@127.0.0.1:${puerto}/${database}`;
}

async function restablecerIntentosCancelacion(pool, correo) {
  const resultado = await pool.query(
    `INSERT INTO bloqueos_cancelacion
      (usuario_id, bloqueado_hasta, motivo, actualizado_en, intentos_reiniciados_en)
     SELECT id, NULL, 'Reinicio manual de intentos para pruebas', NOW(), NOW()
       FROM usuarios
      WHERE lower(email) = lower($1) AND rol = 'pasajero'
     ON CONFLICT (usuario_id) DO UPDATE
       SET bloqueado_hasta = NULL,
           motivo = EXCLUDED.motivo,
           actualizado_en = NOW(),
           intentos_reiniciados_en = EXCLUDED.intentos_reiniciados_en
     RETURNING usuario_id`,
    [correo]
  );
  if (resultado.rowCount === 0) {
    throw new Error(`No se encontró un pasajero demo con el correo ${correo}`);
  }
}

async function main() {
  cargarEntorno();
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Este comando solo se permite fuera de producción');
  }
  const correo = (process.argv[2] || CORREO_PASAJERO_DEMO).trim();
  if (!correo.toLowerCase().endsWith('@appurbe.test')) {
    throw new Error('Solo se permiten cuentas demo con dominio @appurbe.test');
  }
  const pool = new Pool({ connectionString: conexionPostgres() });
  try {
    await aplicarMigraciones(pool);
    await restablecerIntentosCancelacion(pool, correo);
    console.log(`Intentos y bloqueo reiniciados para ${correo}; historial y penalidades conservados.`);
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(JSON.stringify({
      event: 'reset_cancelaciones_demo_failed',
      message: error.message
    }));
    process.exitCode = 1;
  });
}

module.exports = { restablecerIntentosCancelacion };
