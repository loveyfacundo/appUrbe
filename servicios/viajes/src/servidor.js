const express = require('express');
const { crearModuloViajes } = require('./composicion');
const { crearAutenticacionJwt } = require('./infra/http/middlewares/autenticacion-jwt');
const { establecerCorrelacion } = require('./infra/http/middlewares/correlacion');
const { manejarErrores } = require('./infra/http/middlewares/manejo-errores');
const { crearRutasViajes } = require('./infra/http/rutas/viajes');
const { ErrorDeDominio } = require('./dominio/errores/errores');
const { crearVerificadorPostgres } = require('./infra/db/verificador-postgres');
const {
  crearCors,
  crearEncabezadosSeguridad,
  crearLimitador
} = require('./infra/http/middlewares/seguridad');
const { CotizarViaje } = require('../../tarifas/src/cotizar-viaje');
const { crearRutasTarifas } = require('../../tarifas/src/rutas-tarifas');
const { ServicioIdentidad } = require('../../identidad/src/servicio-identidad');
const { crearRutasIdentidad } = require('../../identidad/src/rutas-identidad');
const { ServicioFlota } = require('../../conductores/src/servicio-flota');
const { crearRutasFlota } = require('../../conductores/src/rutas-flota');
const { RepositorioIdentidadPostgres } = require('../../identidad/src/repositorio-identidad');
const {
  RepositorioFlotaMemoria,
  RepositorioFlotaPostgres
} = require('../../conductores/src/repositorio-flota');
const { ConsultarSeguimientoViaje } = require('./dominio/casos-uso/consultar-seguimiento-viaje');

function crearServidor({
  modulo,
  secret = process.env.JWT_SECRET,
  identityBootstrapToken = process.env.IDENTITY_BOOTSTRAP_TOKEN,
  intervaloSeguimientoMs = 1000,
  corsOrigins,
  rateLimits = {},
  rateLimitRedisClient,
  rateLimitPrefix = 'appurbe:rate-limit:',
  verificadorPostgres,
  repositorioFlota: repositorioFlotaInyectado
} = {}) {
  const moduloReal = modulo || crearModuloViajes();
  const clienteRedisRateLimit = rateLimitRedisClient || moduloReal.clienteRedis;
  if (process.env.NODE_ENV === 'production' && !clienteRedisRateLimit) {
    throw new Error('REDIS_URL es obligatorio en producción para compartir los límites de solicitudes');
  }
  const verificadorReal = verificadorPostgres ||
    crearVerificadorPostgres({ pool: moduloReal.pool || undefined });
  const app = express();
  const limitarLogin = crearLimitador({
    windowMs: rateLimits.login?.windowMs ?? 15 * 60 * 1000,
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
    prefix: `${rateLimitPrefix}identity:`
  });
  const crearLimitadorCostoso = () => crearLimitador({
    windowMs: rateLimits.expensive?.windowMs ?? 60 * 1000,
    limit: rateLimits.expensive?.limit ?? 60,
    message: 'Se superó el límite de operaciones. Intente nuevamente más tarde.',
    redisClient: clienteRedisRateLimit,
    prefix: `${rateLimitPrefix}expensive:`
  });
  app.use(crearEncabezadosSeguridad());
  app.use(crearCors(corsOrigins));
  const repositorioFlota = repositorioFlotaInyectado || (moduloReal.pool
    ? new RepositorioFlotaPostgres({ pool: moduloReal.pool })
    : new RepositorioFlotaMemoria());
  const servicioFlota = new ServicioFlota({ repositorio: repositorioFlota });
  const consultarSeguimiento = new ConsultarSeguimientoViaje({
    repositorioViajes: moduloReal.repositorio,
    repositorioUbicaciones: repositorioFlota
  });
  app.locals.modulo = moduloReal;
  app.locals.servicioFlota = servicioFlota;
  app.locals.repositorioFlota = repositorioFlota;
  app.locals.verificadorPostgres = verificadorReal;
  app.use((req, res, next) => {
    if (req.path === '/api/v1/viajes' ||
        req.path.startsWith('/api/v1/viajes/') ||
        req.path === '/api/v1/tarifas' ||
        req.path.startsWith('/api/v1/tarifas/') ||
        req.path.startsWith('/api/v1/identidad') ||
        req.path.startsWith('/api/v1/conductores') ||
        req.path.startsWith('/api/v1/flota')) {
      return establecerCorrelacion(req, res, next);
    }
    return next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));
  app.get('/health/ready', async (req, res) => {
    const dependencies = new Map();
    try {
      await verificadorReal.verificar();
      dependencies.set('postgres', 'ok');
      for (const dependency of await moduloReal.verificar?.() || []) {
        dependencies.set(dependency, 'ok');
      }
      return res.status(200).json({
        status: 'ok',
        dependencies: Object.fromEntries(dependencies)
      });
    } catch (error) {
      dependencies.set(error.dependencia || 'postgres', 'unavailable');
      console.error('Una dependencia no está disponible', error);
      return res.status(503).json({
        status: 'unavailable',
        dependencies: Object.fromEntries(dependencies)
      });
    }
  });
  app.use('/api/v1/viajes', crearLimitadorCostoso(), crearRutasViajes({
    casosUso: {
      ...moduloReal.casosUso,
      consultarSeguimiento
    },
    autenticar: crearAutenticacionJwt(secret),
    intervaloSeguimientoMs
  }));
  app.use('/api/v1/tarifas', crearLimitadorCostoso(), crearRutasTarifas({
    cotizador: new CotizarViaje(),
    autenticar: crearAutenticacionJwt(secret)
  }));
  const autenticarIdentidad = crearAutenticacionJwt(secret);
  app.use('/api/v1/identidad', limitarIdentidad, crearRutasIdentidad({
    servicio: new ServicioIdentidad({
      secret,
      repositorio: moduloReal.pool
        ? new RepositorioIdentidadPostgres({ pool: moduloReal.pool })
        : undefined
    }),
    autenticar: autenticarIdentidad,
    limitarLogin,
    tokenAltaInicial: identityBootstrapToken
  }));
  app.use(['/api/v1/conductores', '/api/v1/flota'], crearLimitadorCostoso(), crearRutasFlota({
    servicio: servicioFlota,
    autenticar: autenticarIdentidad
  }));
  app.use('/api/v1/viajes', (req, res, next) => {
    next(new ErrorDeDominio('NOT_FOUND', 'La ruta solicitada no existe', 404));
  });
  app.use(manejarErrores);
  return app;
}

module.exports = { crearServidor };
