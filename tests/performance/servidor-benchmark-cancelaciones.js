const { monitorEventLoopDelay } = require('node:perf_hooks');
const express = require('express');
const { Pool } = require('pg');
const { crearModuloViajes } = require('../../servicios/viajes/src/composicion');
const { RepositorioViajesPostgres } = require('../../servicios/viajes/src/infra/db/repositorio-viajes-postgres');
const { PublicadorEventosSimulado } = require('../../servicios/viajes/src/infra/mensajeria/publicador-eventos-simulado');
const { RepositorioIdempotenciaMemoria } = require('../../servicios/viajes/src/infra/memoria/repositorio-idempotencia-memoria');
const { PoliticaCancelaciones } = require('../../servicios/viajes/src/dominio/politica-cancelaciones');
const { ESTADOS } = require('../../servicios/viajes/src/dominio/entidades/viaje');

const histogramaLag = monitorEventLoopDelay({ resolution: 10 });
const esperasPareja = new Map();
let server;
let moduleInstance;
let sampling;
let maxMemory = { rss: 0, heapUsed: 0 };
let stopping = false;

function sampleMemory() {
  const memory = process.memoryUsage();
  maxMemory.rss = Math.max(maxMemory.rss, memory.rss);
  maxMemory.heapUsed = Math.max(maxMemory.heapUsed, memory.heapUsed);
}

function resetMetrics() {
  histogramaLag.reset();
  const memory = process.memoryUsage();
  maxMemory = { rss: memory.rss, heapUsed: memory.heapUsed };
}

function readMetrics() {
  sampleMemory();
  return {
    eventLoopLagP99Ms: Number((histogramaLag.percentile(99) / 1e6).toFixed(3)),
    eventLoopLagMaxMs: Number((histogramaLag.max / 1e6).toFixed(3)),
    maxRssMiB: Number((maxMemory.rss / 1024 / 1024).toFixed(2)),
    maxHeapUsedMiB: Number((maxMemory.heapUsed / 1024 / 1024).toFixed(2))
  };
}

function esperarAmbosLectores(id) {
  let entrada = esperasPareja.get(id);
  if (!entrada) {
    let liberar;
    const promise = new Promise((resolve) => { liberar = resolve; });
    entrada = { cantidad: 0, promise, liberar };
    esperasPareja.set(id, entrada);
  }
  entrada.cantidad += 1;
  if (entrada.cantidad === 2) {
    entrada.liberar();
    esperasPareja.delete(id);
  }
  return entrada.promise;
}

class RepositorioViajesIngenuo extends RepositorioViajesPostgres {
  constructor({ pool, politicaCancelaciones }) {
    super({ pool, politicaCancelaciones });
    this.persisteOutbox = false;
  }

  async cancelarViaje({ identificadorViaje, actor, motivo, politicaCancelaciones = this.politicaCancelaciones }) {
    const viaje = await super.buscarPorId(identificadorViaje);
    if (!viaje) throw new Error('No existe el viaje de benchmark');
    const decision = politicaCancelaciones.resolver({ viaje, actor });
    await esperarAmbosLectores(identificadorViaje);
    viaje.cancelarPorPasajero();
    const penalidad = decision.penalidadArs;
    await this.pool.query(
      'UPDATE viajes SET estado = $2, actualizado_en = $3 WHERE id = $1',
      [identificadorViaje, viaje.estado, viaje.actualizadoEn]
    );
    await this.pool.query(
      `INSERT INTO historial_estados_viaje
        (viaje_id, estado, actor_id, motivo, ocurrido_en, estado_previo, penalidad_ars)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [identificadorViaje, viaje.estado, actor.identificador, motivo, viaje.actualizadoEn, decision.estadoAnterior, penalidad]
    );
    viaje.cancelacion = {
      actorTipo: decision.tipoActor,
      actorId: actor.identificador,
      estadoAnterior: decision.estadoAnterior,
      penalidadArs: penalidad,
      moneda: 'ARS',
      motivo,
      ocurridoEn: viaje.actualizadoEn
    };
    return viaje;
  }

  async actualizarEstadoOperativo({ identificadorViaje, actorId, estado }) {
    const viaje = await super.buscarPorId(identificadorViaje);
    if (!viaje) throw new Error('No existe el viaje de benchmark');
    const anterior = viaje.estado;
    await esperarAmbosLectores(identificadorViaje);
    if (estado === ESTADOS.EN_CAMINO) viaje.marcarEnCamino(actorId);
    if (estado === ESTADOS.EN_ORIGEN) viaje.llegarAlOrigen(actorId);
    if (estado === ESTADOS.EN_CURSO) viaje.iniciarEnCurso(actorId);
    await this.pool.query(
      'UPDATE viajes SET estado = $2, actualizado_en = $3 WHERE id = $1',
      [identificadorViaje, viaje.estado, viaje.actualizadoEn]
    );
    await this.pool.query(
      `INSERT INTO historial_estados_viaje
        (viaje_id, estado, actor_id, ocurrido_en, estado_previo, penalidad_ars)
       VALUES ($1, $2, $3, $4, $5, 0)`,
      [identificadorViaje, viaje.estado, actorId, viaje.actualizadoEn, anterior]
    );
    return viaje;
  }
}

async function close() {
  if (stopping) return;
  stopping = true;
  clearInterval(sampling);
  histogramaLag.disable();
  if (server) {
    const cerrado = new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await cerrado;
  }
  if (moduleInstance) await moduleInstance.cerrar();
  if (process.send) process.send({ type: 'stopped' });
}

async function start() {
  const schema = process.env.BENCH_SCHEMA;
  const variant = process.env.BENCH_VARIANT;
  const connectionString = process.env.TEST_DATABASE_URL;
  if (!/^[a-z0-9_]+$/.test(schema || '')) throw new Error('BENCH_SCHEMA no es válido');
  if (!['ingenua', 'final'].includes(variant)) throw new Error('BENCH_VARIANT debe ser ingenua o final');
  if (!connectionString) throw new Error('TEST_DATABASE_URL es obligatorio');

  const pool = new Pool({
    connectionString,
    options: `-c search_path=${schema},public`,
    // La variante ingenua mantiene una conexión por lector mientras espera
    // a su pareja. El pool debe permitir que las 100 operaciones concurrentes
    // lleguen a la barrera, de lo contrario se bloquean entre sí.
    max: 80
  });
  const politicaCancelaciones = new PoliticaCancelaciones({
    penalidadPasajeroAlLlegarArs: Number(process.env.BENCH_PENALTY_ARS || 3145),
    limiteCancelaciones: 100000
  });
  const repositorio = variant === 'ingenua'
    ? new RepositorioViajesIngenuo({ pool, politicaCancelaciones })
    : new RepositorioViajesPostgres({ pool, politicaCancelaciones });
  const noDistribuido = {
    ejecutar: (_clave, trabajo) => trabajo(),
    iniciar: async () => {},
    verificar: async () => {},
    cerrar: async () => {}
  };
  moduleInstance = crearModuloViajes({
    pool,
    repositorio,
    idempotencia: variant === 'ingenua' ? new RepositorioIdempotenciaMemoria() : undefined,
    politicaCancelaciones,
    bloqueador: noDistribuido,
    publicador: new PublicadorEventosSimulado(),
    consumidor: noDistribuido,
    despachadorOutbox: noDistribuido
  });
  await moduleInstance.iniciar();
  const app = express();
  app.use(express.json({ limit: '16kb' }));
  app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
  app.post('/cancel', async (req, res, next) => {
    try {
      const result = await moduleInstance.casosUso.cancelar.ejecutar({
        identificadorViaje: req.body.tripId,
        actor: { identificador: req.body.passengerId, roles: ['pasajero'] },
        motivo: 'Benchmark cancelación',
        claveIdempotencia: req.body.idempotencyKey,
        idCorrelacion: req.body.correlationId
      });
      res.status(200).json({ status: result.estado });
    } catch (error) {
      next(error);
    }
  });
  app.post('/transition', async (req, res, next) => {
    try {
      const result = await moduleInstance.casosUso.actualizarEstado.ejecutar({
        identificadorViaje: req.body.tripId,
        actor: { identificador: req.body.driverId, roles: ['chofer'] },
        estado: req.body.status,
        claveIdempotencia: req.body.idempotencyKey,
        idCorrelacion: req.body.correlationId
      });
      res.status(200).json({ status: result.estado });
    } catch (error) {
      if (error.codigo === 'CONFLICT') return res.status(409).json({ code: error.codigo });
      return next(error);
    }
  });
  app.use((error, _req, res, _next) => {
    if (error.codigo !== 'CONFLICT') console.error('Error en operación del benchmark', error);
    const status = error.codigo === 'CONFLICT' ? 409 : 500;
    res.status(status).json({ code: error.codigo || 'INTERNAL_ERROR' });
  });
  histogramaLag.enable();
  sampling = setInterval(sampleMemory, 100);
  sampling.unref();
  server = app.listen(0, '127.0.0.1', 2048);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  process.send({ type: 'ready', port: server.address().port });
}

process.on('message', async (message) => {
  try {
    if (message.type === 'reset-metrics') {
      resetMetrics();
      process.send({ type: 'metrics-reset' });
    } else if (message.type === 'read-metrics') {
      process.send({ type: 'metrics', data: readMetrics() });
    } else if (message.type === 'stop') {
      await close();
    }
  } catch (error) {
    process.send({ type: 'error', message: error.message, stack: error.stack });
  }
});

start().catch((error) => {
  if (process.send) process.send({ type: 'error', message: error.message, stack: error.stack });
  close().catch(() => {}).finally(() => { process.exitCode = 1; });
});
