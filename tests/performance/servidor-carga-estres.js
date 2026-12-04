const crypto = require('node:crypto');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const {
  crearModuloViajes,
  crearComposicionServidor
} = require('../../servicios/viajes/src/composicion');
const { crearServidor } = require('../../servicios/viajes/src/servidor');
const { BloqueadorMemoria } = require('../../servicios/viajes/src/infra/memoria/bloqueador-memoria');
const { PublicadorEventosSimulado } = require('../../servicios/viajes/src/infra/mensajeria/publicador-eventos-simulado');
const { crearCotizadorDePrueba } = require('../../servicios/tarifas/tests/cotizador-prueba');
const { PoliticaCancelaciones } = require('../../servicios/viajes/src/dominio/politica-cancelaciones');

const histogramaLag = monitorEventLoopDelay({ resolution: 10 });
let servidor;
let modulo;
let muestreadorMemoria;
let memoriaMaxima = { rss: 0, heapUsed: 0 };
let cerrando = false;

function muestrearMemoria() {
  const memoria = process.memoryUsage();
  memoriaMaxima.rss = Math.max(memoriaMaxima.rss, memoria.rss);
  memoriaMaxima.heapUsed = Math.max(memoriaMaxima.heapUsed, memoria.heapUsed);
}

function leerMetricas() {
  muestrearMemoria();
  return {
    eventLoopLagP99Ms: Number((histogramaLag.percentile(99) / 1e6).toFixed(2)),
    eventLoopLagMaxMs: Number((histogramaLag.max / 1e6).toFixed(2)),
    maxRssMiB: Number((memoriaMaxima.rss / (1024 * 1024)).toFixed(2)),
    maxHeapUsedMiB: Number((memoriaMaxima.heapUsed / (1024 * 1024)).toFixed(2)),
    currentRssMiB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2)),
    currentHeapUsedMiB: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(2))
  };
}

async function cerrar() {
  if (cerrando) return;
  cerrando = true;
  clearInterval(muestreadorMemoria);
  histogramaLag.disable();
  if (servidor) {
    await new Promise((resolve, reject) => {
      servidor.close((error) => (error ? reject(error) : resolve()));
    });
  }
  await modulo?.cerrar?.();
  if (process.send) process.send({ type: 'stopped' });
}

function construirRateLimits() {
  const multiplicador = Number(process.env.BENCH_RATE_LIMIT_MULTIPLIER || 1);
  if (!Number.isFinite(multiplicador) || multiplicador <= 1) return {};
  return {
    login: { windowMs: 60_000, limit: Math.round(50 * multiplicador) },
    identity: { windowMs: 60_000, limit: Math.round(500 * multiplicador) },
    viajes: { windowMs: 60_000, limit: Math.round(120 * multiplicador) },
    tarifas: { windowMs: 60_000, limit: Math.round(60 * multiplicador) },
    flota: { windowMs: 60_000, limit: Math.round(120 * multiplicador) }
  };
}

async function iniciar() {
  const secret = process.env.BENCH_JWT_SECRET || crypto.randomBytes(32).toString('hex');
  const bootstrapToken = process.env.BENCH_BOOTSTRAP_TOKEN || crypto.randomBytes(32).toString('hex');

  process.env.REDIS_URL = '';
  process.env.RABBITMQ_URL = '';

  const dependenciaPasiva = {
    iniciar: async () => {},
    verificar: async () => {},
    cerrar: async () => {}
  };

  const cotizador = crearCotizadorDePrueba();
  modulo = crearModuloViajes({
    cotizador,
    publicador: new PublicadorEventosSimulado(),
    bloqueador: new BloqueadorMemoria(),
    consumidor: dependenciaPasiva,
    despachadorOutbox: dependenciaPasiva,
    politicaCancelaciones: new PoliticaCancelaciones({
      limiteCancelaciones: 100000,
      periodoDias: 30,
      bloqueoHoras: 24
    })
  });
  await modulo.iniciar();

  const composicion = crearComposicionServidor({
    modulo,
    secret,
    cotizador,
    verificadorPostgres: { verificar: async () => {} }
  });

  const app = crearServidor({
    composicion,
    secret,
    identityBootstrapToken: bootstrapToken,
    rateLimits: construirRateLimits(),
    rateLimitPrefix: `bench-load-stress:${crypto.randomUUID()}:`
  });

  histogramaLag.enable();
  muestreadorMemoria = setInterval(muestrearMemoria, 500);
  muestreadorMemoria.unref();

  servidor = app.listen(0, '127.0.0.1', 2048);
  await new Promise((resolve, reject) => {
    servidor.once('listening', resolve);
    servidor.once('error', reject);
  });

  process.send({
    type: 'ready',
    port: servidor.address().port,
    secret,
    bootstrapToken
  });
}

process.on('message', async (mensaje) => {
  try {
    if (mensaje.type === 'reset-metrics') {
      histogramaLag.reset();
      const memoria = process.memoryUsage();
      memoriaMaxima = { rss: memoria.rss, heapUsed: memoria.heapUsed };
      process.send({ type: 'metrics-reset' });
    } else if (mensaje.type === 'read-metrics') {
      process.send({ type: 'metrics', data: leerMetricas() });
    } else if (mensaje.type === 'stop') {
      await cerrar();
    }
  } catch (error) {
    process.send({ type: 'error', message: error.message, stack: error.stack });
  }
});

iniciar().catch((error) => {
  if (process.send) {
    process.send({ type: 'error', message: error.message, stack: error.stack });
  }
  cerrar().finally(() => {
    process.exitCode = 1;
  });
});
