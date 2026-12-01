const { Pool } = require('pg');
const { obtenerArchivosMigracion } = require('./aplicar-migraciones');

function crearVerificadorPostgres({
  connectionString = process.env.DATABASE_URL,
  pool = new Pool({ connectionString })
} = {}) {
  async function verificar() {
    await pool.query('SELECT 1');
    const archivosRequeridos = obtenerArchivosMigracion();
    const resultado = await pool.query('SELECT archivo FROM esquema_migraciones');
    const archivosAplicados = new Set(resultado.rows.map(({ archivo }) => archivo));
    const pendientes = archivosRequeridos.filter((archivo) => !archivosAplicados.has(archivo));

    if (pendientes.length > 0) {
      throw new Error(`Hay migraciones pendientes: ${pendientes.join(', ')}`);
    }
  }

  async function cerrar() {
    await pool.end();
  }

  return { verificar, cerrar, pool };
}

module.exports = { crearVerificadorPostgres };
