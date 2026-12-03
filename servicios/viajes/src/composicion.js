const { RepositorioViajesMemoria } = require('./infra/memoria/repositorio-viajes-memoria');
const { RepositorioIdempotenciaMemoria } = require('./infra/memoria/repositorio-idempotencia-memoria');
const { PublicadorEventosSimulado } = require('./infra/mensajeria/publicador-eventos-simulado');
const { SolicitarViaje } = require('./dominio/casos-uso/solicitar-viaje');
const { ObtenerViaje } = require('./dominio/casos-uso/obtener-viaje');
const { CancelarViaje } = require('./dominio/casos-uso/cancelar-viaje');
const { ActualizarEstadoViaje } = require('./dominio/casos-uso/actualizar-estado-viaje');
const { AceptarAsignacion } = require('./dominio/casos-uso/aceptar-asignacion');
const { Pool } = require('pg');
const { RepositorioViajesPostgres } = require('./infra/db/repositorio-viajes-postgres');
const { RepositorioIdempotenciaPostgres } = require('./infra/db/repositorio-idempotencia-postgres');
const { aplicarMigraciones } = require('./infra/db/aplicar-migraciones');
const { RepositorioOutboxPostgres } = require('./infra/db/outbox');
const { DespachadorOutbox } = require('./infra/mensajeria/despachador-outbox');
const { BloqueadorMemoria } = require('./infra/memoria/bloqueador-memoria');
const { BloqueadorRedis } = require('./infra/redis/bloqueador-redis');
const { PublicadorEventosRabbitMQ } = require('./infra/mensajeria/publicador-eventos-rabbitmq');
const { ConsumidorDriverAssigned } = require('./infra/mensajeria/consumidor-driver-assigned');
const { ConsultarHistorial } = require('./dominio/casos-uso/consultar-historial');
const { ConsultarViajesEnCurso } = require('./dominio/casos-uso/consultar-viajes-en-curso');
const { CobroSimulado } = require('../../pagos/src/cobro-simulado');
const { RepositorioPagosMemoria } = require('../../pagos/src/repositorio-pagos-memoria');
const { RepositorioPagosPostgres } = require('../../pagos/src/repositorio-pagos-postgres');
const { crearPoliticaCancelacionesDesdeEntorno } = require('./dominio/politica-cancelaciones');
const { ConsultarSeguimientoViaje } = require('./dominio/casos-uso/consultar-seguimiento-viaje');
const { crearVerificadorPostgres } = require('./infra/db/verificador-postgres');
const { CotizarViaje } = require('../../tarifas/src/cotizar-viaje');
const { ServicioIdentidad } = require('../../identidad/src/servicio-identidad');
const { RepositorioIdentidadPostgres } = require('../../identidad/src/repositorio-identidad');
const { ServicioFlota } = require('../../conductores/src/servicio-flota');
const {
  RepositorioFlotaMemoria,
  RepositorioFlotaPostgres
} = require('../../conductores/src/repositorio-flota');
const { GestorOfertas } = require('../../asignacion/src/gestionar-ofertas');
const { RepositorioOfertasMemoria } = require('../../asignacion/src/repositorio-ofertas-memoria');
const { RepositorioOfertasPostgres } = require('../../asignacion/src/repositorio-ofertas-postgres');
const { logger } = require('../../../observabilidad/logger-json');

function crearPoolDb(url) {
  return url ? new Pool({ connectionString: url }) : null;
}

function crearClienteRedis(url) {
  if (!url) return null;
  const cliente = require('redis').createClient({
    url,
    socket: {
      connectTimeout: 1000,
      reconnectStrategy: (reintentos) => (reintentos > 2 ? false : reintentos * 100)
    }
  });
  cliente.on('error', (error) => {
    logger.error('redis.connection.failed', error);
  });
  return cliente;
}

function inicializarPersistencia(dependencias, politicaCancelaciones) {
  const pool = dependencias.pool ?? crearPoolDb(process.env.DATABASE_URL);
  const repositorio = dependencias.repositorio ?? (pool
    ? new RepositorioViajesPostgres({ pool, politicaCancelaciones })
    : new RepositorioViajesMemoria({ politicaCancelaciones }));
  const idempotencia = dependencias.idempotencia ?? (pool ? new RepositorioIdempotenciaPostgres({ pool }) : new RepositorioIdempotenciaMemoria());
  return { pool, repositorio, idempotencia };
}

function inicializarBloqueo(dependencias) {
  const clienteRedis = dependencias.clienteRedis ?? crearClienteRedis(process.env.REDIS_URL);
  const bloqueador = dependencias.bloqueador ?? (clienteRedis ? new BloqueadorRedis({ client: clienteRedis }) : new BloqueadorMemoria());
  return { clienteRedis, bloqueador };
}

function inicializarMensajeria(dependencias, pool, repositorio) {
  const rabbitUrl = process.env.RABBITMQ_URL;
  const amqp = rabbitUrl ? require('amqplib') : null;

  const publicador = dependencias.publicador ?? (rabbitUrl
    ? new PublicadorEventosRabbitMQ({ url: rabbitUrl, amqp })
    : new PublicadorEventosSimulado());

  const consumidor = dependencias.consumidor ?? (rabbitUrl && pool
    ? new ConsumidorDriverAssigned({ url: rabbitUrl, amqp, repositorio })
    : null);

  const despachadorOutbox = dependencias.despachadorOutbox ?? (pool
    ? new DespachadorOutbox({ repositorio: new RepositorioOutboxPostgres({ pool }), publicador })
    : null);

  return { publicador, consumidor, despachadorOutbox };
}

async function ejecutarVerificacion(nombreDependencia, fn) {
  try {
    await fn();
  } catch (error) {
    error.dependencia = nombreDependencia;
    throw error;
  }
}

async function verificarDependencias({ clienteRedis, bloqueador, publicador, consumidor, despachadorOutbox }) {
  const dependenciasExternas = [];
  if (clienteRedis) {
    await ejecutarVerificacion('redis', () => bloqueador.verificar());
    dependenciasExternas.push('redis');
  }
  if (publicador?.verificar) {
    await ejecutarVerificacion('rabbitmq', () => publicador.verificar());
    dependenciasExternas.push('rabbitmq');
  }
  if (consumidor) {
    await ejecutarVerificacion('rabbitmq', () => consumidor.verificar());
  }
  if (despachadorOutbox) {
    await ejecutarVerificacion('postgres', () => despachadorOutbox.verificar());
  }
  return dependenciasExternas;
}

async function cerrarRecursos({ despachadorOutbox, consumidor, pool, publicador, clienteRedis }) {
  const tareas = [
    despachadorOutbox && (() => despachadorOutbox.cerrar()),
    consumidor && (() => consumidor.cerrar()),
    pool && (() => pool.end()),
    publicador?.cerrar && (() => publicador.cerrar()),
    clienteRedis?.isOpen && (() => clienteRedis.quit())
  ].filter(Boolean);

  const errores = [];
  for (const cerrar of tareas) {
    try {
      await cerrar();
    } catch (error) {
      errores.push(error);
    }
  }
  if (errores.length > 0) {
    throw new AggregateError(errores, 'No se pudieron cerrar todos los recursos del módulo');
  }
}

function instanciarCasosUso({
  repositorio,
  idempotencia,
  publicador,
  bloqueador,
  politicaCancelaciones,
  pool,
  cotizador,
  cobroSimulado: cobroSimuladoInyectado
}) {
  const cobroSimulado = cobroSimuladoInyectado || new CobroSimulado({
    repositorio: pool
      ? new RepositorioPagosPostgres({ pool })
      : new RepositorioPagosMemoria()
  });
  return {
    solicitar: new SolicitarViaje({ repositorio, idempotencia, publicador, cotizador }),
    obtener: new ObtenerViaje({ repositorio }),
    cancelar: new CancelarViaje({
      repositorio,
      idempotencia,
      publicador,
      bloqueador,
      politicaCancelaciones
    }),
    actualizarEstado: new ActualizarEstadoViaje({
      repositorio,
      publicador,
      idempotencia,
      bloqueador,
      cobroSimulado,
      cotizador
    }),
    aceptarAsignacion: new AceptarAsignacion({
      repositorio,
      idempotencia,
      publicador,
      bloqueador
    }),
    consultarHistorial: new ConsultarHistorial({ repositorio }),
    consultarViajesEnCurso: new ConsultarViajesEnCurso({ repositorio })
  };
}

function crearModuloViajes(dependencias = {}) {
  const cotizador = dependencias.cotizador || new CotizarViaje();
  const politicaCancelaciones = dependencias.politicaCancelaciones ??
    crearPoliticaCancelacionesDesdeEntorno();
  const { pool, repositorio, idempotencia } = inicializarPersistencia(dependencias, politicaCancelaciones);
  const { clienteRedis, bloqueador } = inicializarBloqueo(dependencias);
  const { publicador, consumidor, despachadorOutbox } = inicializarMensajeria(dependencias, pool, repositorio);

  return {
    repositorio,
    clienteRedis,
    politicaCancelaciones,
    idempotencia,
    publicador,
    bloqueador,
    pool,
    despachadorOutbox,
    iniciar: async () => {
      if (pool) await aplicarMigraciones(pool);
      if (consumidor) {
        try {
          await consumidor.iniciar();
        } catch (error) {
          logger.warn('rabbitmq.consumer.retrying', { errorName: error.name });
        }
      }
      if (despachadorOutbox) await despachadorOutbox.iniciar();
    },
    verificar: async () => {
      return verificarDependencias({
        clienteRedis,
        bloqueador,
        publicador,
        consumidor,
        despachadorOutbox
      });
    },
    cerrar: async () => {
      return cerrarRecursos({
        despachadorOutbox,
        consumidor,
        pool,
        publicador,
        clienteRedis
      });
    },
    casosUso: instanciarCasosUso({
      repositorio,
      idempotencia,
      publicador,
      bloqueador,
      politicaCancelaciones,
      pool,
      cotizador,
      cobroSimulado: dependencias.cobroSimulado
    }),
    cotizador
  };
}

function crearComposicionServidor({
  modulo: moduloInyectado,
  secret = process.env.JWT_SECRET,
  repositorioFlota: repositorioFlotaInyectado,
  repositorioIdentidad: repositorioIdentidadInyectado,
  servicioFlota: servicioFlotaInyectado,
  servicioIdentidad: servicioIdentidadInyectado,
  cotizador: cotizadorInyectado,
  consultarSeguimiento: consultarSeguimientoInyectado,
  verificadorPostgres: verificadorPostgresInyectado,
  gestorOfertas: gestorOfertasInyectado,
  repositorioOfertas: repositorioOfertasInyectado,
  radioDespachoMetros = 5000,
  ...dependenciasModulo
} = {}) {
  const cotizador = cotizadorInyectado || moduloInyectado?.cotizador || new CotizarViaje();
  const modulo = moduloInyectado || crearModuloViajes({ ...dependenciasModulo, cotizador });
  const repositorioFlota = repositorioFlotaInyectado || (modulo.pool
    ? new RepositorioFlotaPostgres({ pool: modulo.pool })
    : new RepositorioFlotaMemoria());
  const repositorioIdentidad = repositorioIdentidadInyectado || (modulo.pool
    ? new RepositorioIdentidadPostgres({ pool: modulo.pool })
    : undefined);
  const servicioFlota = servicioFlotaInyectado ||
    new ServicioFlota({ repositorio: repositorioFlota });
  const repositorioOfertas = repositorioOfertasInyectado ||
    (modulo.pool
      ? new RepositorioOfertasPostgres({ pool: modulo.pool })
      : new RepositorioOfertasMemoria());
  modulo.repositorio?.configurarRepositorioOfertas?.(repositorioOfertas);
  const gestorOfertas = gestorOfertasInyectado === null
    ? null
    : gestorOfertasInyectado || new GestorOfertas({
      repositorioViajes: modulo.repositorio,
      repositorioOfertas,
      buscadorConductores: async ({ viaje }) => {
        const candidatos = await repositorioFlota.buscarCercanos({
          latitude: viaje.origen.latitud,
          longitude: viaje.origen.longitud,
          radiusMeters: radioDespachoMetros
        });
        return candidatos.map(({ driverId, distanceMeters }) => ({
          id: driverId,
          distanceMeters
        }));
      }
    });

  return {
    modulo,
    repositorioFlota,
    repositorioOfertas,
    servicioFlota,
    servicioIdentidad: servicioIdentidadInyectado || new ServicioIdentidad({
      secret,
      repositorio: repositorioIdentidad
    }),
    cotizador,
    consultarSeguimiento: consultarSeguimientoInyectado || new ConsultarSeguimientoViaje({
      repositorioViajes: modulo.repositorio,
      repositorioUbicaciones: repositorioFlota
    }),
    gestorOfertas,
    verificadorPostgres: verificadorPostgresInyectado ||
      crearVerificadorPostgres({ pool: modulo.pool || undefined })
  };
}

module.exports = { crearModuloViajes, crearComposicionServidor };
