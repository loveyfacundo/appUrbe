const test = require('node:test');
const assert = require('node:assert/strict');
const {
  aplicarMigraciones,
  obtenerArchivosMigracion,
  DIRECTORIO_MIGRACIONES
} = require('../src/infra/db/aplicar-migraciones');
const { crearVerificadorPostgres } = require('../src/infra/db/verificador-postgres');

test('el readiness verifica conectividad y todas las migraciones aplicadas', async () => {
  const consultas = [];
  const pool = {
    async query(texto) {
      consultas.push(texto);
      if (texto === 'SELECT 1') return { rows: [] };
      return {
        rows: obtenerArchivosMigracion().map((archivo) => ({ archivo }))
      };
    }
  };
  const verificador = crearVerificadorPostgres({ pool });

  await verificador.verificar();

  assert.deepEqual(consultas, [
    'SELECT 1',
    'SELECT archivo FROM esquema_migraciones'
  ]);
});

test('el readiness falla si hay migraciones sin aplicar', async () => {
  const pool = {
    async query(texto) {
      if (texto === 'SELECT 1') return { rows: [] };
      return { rows: [] };
    }
  };
  const verificador = crearVerificadorPostgres({ pool });

  await assert.rejects(
    verificador.verificar(),
    /Hay migraciones pendientes: 001-viajes-idempotencia\.sql/
  );
});

test('aplica migraciones ordenadas y registra cada archivo', async () => {
  const consultas = [];
  const cliente = {
    async query(texto, parametros) {
      consultas.push({ texto, parametros });
      if (texto.includes('SELECT archivo FROM esquema_migraciones')) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {}
  };
  const pool = {
    async query(texto, parametros) {
      consultas.push({ texto, parametros });
      return { rows: [], rowCount: 1 };
    },
    async connect() {
      return cliente;
    }
  };

  await aplicarMigraciones(pool);
  const archivosAplicados = consultas
    .filter(({ texto }) => texto.includes('INSERT INTO esquema_migraciones'))
    .map(({ parametros }) => parametros[0]);
  assert.deepEqual(archivosAplicados, [
    '001-viajes-idempotencia.sql',
    '002-esquema-plataforma.sql',
    '003-eventos-procesados.sql',
    '004-eventos-outbox.sql',
    '005-invariantes-concurrencia.sql',
    '006-identidad-flota-ubicacion.sql',
    '007-viajes-tarifas-pagos.sql',
    '008-busqueda-geografica-privacidad.sql',
    '009-cancelaciones-penalidades.sql',
    '010-ofertas-asignacion-persistentes.sql',
    '011-metricas-estimadas-viaje.sql',
    '012-chofer-llego-origen.sql',
    '013-pago-simulado-penalidades.sql',
    '014-reinicio-intentos-cancelacion.sql'
  ]);
  assert.ok(consultas.some(({ texto }) => texto.includes('CREATE TABLE IF NOT EXISTS eventos_procesados')));
  assert.ok(consultas.some(({ texto }) => texto.includes('CREATE TABLE IF NOT EXISTS eventos_outbox')));
  assert.ok(consultas.some(({ texto }) => texto.includes('CREATE TABLE IF NOT EXISTS bloqueos_cancelacion')));
  assert.ok(consultas.some(({ texto }) => texto.includes('ADD COLUMN IF NOT EXISTS intentos_reiniciados_en')));
  assert.ok(consultas.some(({ texto }) => texto.includes('CREATE TABLE IF NOT EXISTS ofertas_asignacion')));
  assert.ok(consultas.some(({ texto }) => texto.includes('pg_advisory_xact_lock')));
});
