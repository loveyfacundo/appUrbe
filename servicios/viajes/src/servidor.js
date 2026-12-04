const express = require('express');
const { ipKeyGenerator } = require('express-rate-limit');
const { crearAutenticacionJwt } = require('./infra/http/middlewares/autenticacion-jwt');
const { establecerCorrelacion } = require('./infra/http/middlewares/correlacion');
const { manejarErrores } = require('./infra/http/middlewares/manejo-errores');
const { crearRutasViajes } = require('./infra/http/rutas/viajes');
const { ErrorDeDominio } = require('./dominio/errores/errores');
const {
  crearCors,
  crearEncabezadosSeguridad,
  crearLimitador
} = require('./infra/http/middlewares/seguridad');
const { crearRutasTarifas } = require('../../tarifas/src/rutas-tarifas');
const { crearRutasIdentidad } = require('../../identidad/src/rutas-identidad');
const { crearRutasFlota } = require('../../conductores/src/rutas-flota');
const { logger } = require('../../../observabilidad/logger-json');

function crearServidor({
  composicion,
  secret = process.env.JWT_SECRET,
  identityBootstrapToken = process.env.IDENTITY_BOOTSTRAP_TOKEN,
  intervaloSeguimientoMs = 1000,
  corsOrigins,
  rateLimits = {},
  rateLimitRedisClient,
  rateLimitPrefix = 'appurbe:rate-limit:'
} = {}) {
  if (!composicion) {
    throw new TypeError('crearServidor requiere las dependencias de crearComposicionServidor');
  }
  const {
    modulo,
    repositorioFlota,
    repositorioOfertas,
    servicioFlota,
    servicioIdentidad,
    cotizador,
    consultarSeguimiento,
    gestorOfertas,
    verificadorPostgres
  } = composicion;
  const clienteRedisRateLimit = rateLimitRedisClient || modulo.clienteRedis;
  if (process.env.NODE_ENV === 'production' && !clienteRedisRateLimit) {
    throw new Error('REDIS_URL es obligatorio en producción para compartir los límites de solicitudes');
  }
  const app = express();
  const limitarLogin = crearLimitador({
    windowMs: rateLimits.login?.windowMs ??
      Number(process.env.LOGIN_RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000),
    limit: rateLimits.login?.limit ?? 5,
    message: 'Demasiados intentos de inicio de sesión. Intente nuevamente más tarde.',
    redisClient: clienteRedisRateLimit,
    prefix: `${rateLimitPrefix}login:`
  });
  const limitarIdentidad = crearLimitador({
    windowMs: rateLimits.identity?.windowMs ?? 15 * 60 * 1000,
    limit: rateLimits.identity?.limit ?? 10,
    message: 'Se superó el límite de solicitudes de identidad. Intente nuevamente más tarde.',
    redisClient: clienteRedisRateLimit,
    prefix: `${rateLimitPrefix}identity:`,
    skip: (req) => ['/sesion', '/auth/session', '/logout', '/auth/logout'].includes(req.path)
  });
  const crearLimitadorOperaciones = (grupo, limitePredeterminado) => {
    const configuracion = { ...rateLimits.expensive, ...rateLimits[grupo] };
    return crearLimitador({
      windowMs: configuracion.windowMs ?? 60 * 1000,
      limit: configuracion.limit ?? limitePredeterminado,
      message: 'Se superó el límite de operaciones. Intente nuevamente más tarde.',
      redisClient: clienteRedisRateLimit,
      prefix: `${rateLimitPrefix}${grupo}:`,
      keyGenerator: (req) => req.actor?.identificador
        ? `usuario:${req.actor.identificador}`
        : ipKeyGenerator(req.ip)
    });
  };
  app.use(crearEncabezadosSeguridad());
  app.use(crearCors(corsOrigins));
  app.locals.modulo = modulo;
  app.locals.servicioFlota = servicioFlota;
  app.locals.repositorioFlota = repositorioFlota;
  app.locals.repositorioOfertas = repositorioOfertas;
  app.locals.gestorOfertas = gestorOfertas;
  app.locals.verificadorPostgres = verificadorPostgres;
  app.use((req, res, next) => {
    const requiereCorrelacion = req.path === '/api/v1/viajes' ||
      req.path.startsWith('/api/v1/viajes/') ||
      req.path === '/api/v1/tarifas' ||
      req.path.startsWith('/api/v1/tarifas/') ||
      req.path.startsWith('/api/v1/identidad') ||
      req.path.startsWith('/api/v1/conductores') ||
      req.path.startsWith('/api/v1/flota');
    return establecerCorrelacion(req, res, next, { requerido: requiereCorrelacion });
  });
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));
  app.get(['/health/ready', '/ready'], async (req, res) => {
    const dependencies = new Map();
    try {
      await verificadorPostgres.verificar();
      dependencies.set('postgres', 'ok');
      for (const dependency of await modulo.verificar?.() || []) {
        dependencies.set(dependency, 'ok');
      }
      return res.status(200).json({
        status: 'ok',
        dependencies: Object.fromEntries(dependencies)
      });
    } catch (error) {
      dependencies.set(error.dependencia || 'postgres', 'unavailable');
      logger.error('dependency.readiness.failed', error, {
        dependency: error.dependencia || 'postgres'
      });
      return res.status(503).json({
        status: 'unavailable',
        dependencies: Object.fromEntries(dependencies)
      });
    }
  });
  const autenticarIdentidad = crearAutenticacionJwt(secret);
  app.use('/api/v1/viajes', crearRutasViajes({
    casosUso: {
      ...modulo.casosUso,
      consultarSeguimiento
    },
    gestorOfertas,
    repositorioFlota,
    repositorioViajes: modulo.repositorio,
    repositorioIdentidad: servicioIdentidad.repositorio,
    cobroSimulado: modulo.casosUso.actualizarEstado.cobroSimulado,
    politicaCancelaciones: modulo.politicaCancelaciones,
    cotizador,
    autenticar: autenticarIdentidad,
    limitarOperaciones: crearLimitadorOperaciones('viajes', 120),
    intervaloSeguimientoMs
  }));
  app.use('/api/v1/tarifas', crearRutasTarifas({
    cotizador,
    autenticar: autenticarIdentidad,
    limitarOperaciones: crearLimitadorOperaciones('tarifas', 60)
  }));
  app.use('/api/v1/identidad', limitarIdentidad, crearRutasIdentidad({
    servicio: servicioIdentidad,
    autenticar: autenticarIdentidad,
    limitarLogin,
    tokenAltaInicial: identityBootstrapToken
  }));
  app.use(['/api/v1/conductores', '/api/v1/flota'], crearRutasFlota({
    servicio: servicioFlota,
    autenticar: autenticarIdentidad,
    limitarOperaciones: crearLimitadorOperaciones('flota', 120)
  }));
  app.use('/api/v1/viajes', (req, res, next) => {
    next(new ErrorDeDominio('NOT_FOUND', 'La ruta solicitada no existe', 404));
  });
  app.use(manejarErrores);
  return app;
}

module.exports = { crearServidor };
