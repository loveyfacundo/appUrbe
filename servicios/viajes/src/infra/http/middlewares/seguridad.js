const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const helmet = require('helmet');

const ORIGENES_DESARROLLO = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173'
];

function normalizarOrigen(origen) {
  let url;
  try {
    url = new URL(origen);
  } catch {
    throw new TypeError(`Origen CORS inválido: ${origen}`);
  }
  if (!['http:', 'https:'].includes(url.protocol) ||
      url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash) {
    throw new TypeError(`Origen CORS inválido: ${origen}`);
  }
  return url.origin;
}

function obtenerOrigenesPermitidos(configurados = process.env.CORS_ORIGINS) {
  let origenes;
  if (configurados === undefined) {
    origenes = process.env.NODE_ENV === 'production' ? [] : ORIGENES_DESARROLLO;
  } else if (Array.isArray(configurados)) {
    origenes = configurados;
  } else if (typeof configurados === 'string') {
    origenes = configurados.split(',');
  } else {
    throw new TypeError('CORS_ORIGINS debe ser una lista de orígenes');
  }
  if (origenes.some((origen) => typeof origen !== 'string')) {
    throw new TypeError('CORS_ORIGINS debe contener solo textos');
  }
  return new Set(
    origenes.map((origen) => origen.trim()).filter(Boolean).map(normalizarOrigen)
  );
}

const DIRECTIVAS_CSP_BASE = Object.freeze({
  defaultSrc: ["'self'"],
  baseUri: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  scriptSrc: ["'self'"],
  styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", 'data:', 'blob:', 'https://tiles.openfreemap.org'],
  fontSrc: ["'self'", 'data:', 'https://tiles.openfreemap.org'],
  workerSrc: ["'self'", 'blob:'],
  childSrc: ["'self'", 'blob:'],
  connectSrc: [
    "'self'",
    'https://tiles.openfreemap.org',
    'https://photon.komoot.io',
    'https://nominatim.openstreetmap.org',
    'https://router.project-osrm.org'
  ],
  formAction: ["'self'"]
});

function crearCors(configurados) {
  const origenesPermitidos = obtenerOrigenesPermitidos(configurados);
  return cors({
    origin(origen, callback) {
      callback(null, !origen || origenesPermitidos.has(origen));
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'X-Bootstrap-Token',
      'X-Correlation-Id',
      'Idempotency-Key'
    ]
  });
}

function crearEncabezadosSeguridad(
  produccion = process.env.NODE_ENV === 'production',
  forzarHttps = process.env.FORCE_HTTPS === 'true'
) {
  return helmet({
    strictTransportSecurity: produccion
      ? { maxAge: 31536000, includeSubDomains: true }
      : false,
    contentSecurityPolicy: {
      directives: {
        ...DIRECTIVAS_CSP_BASE,
        'upgrade-insecure-requests': forzarHttps ? [] : null
      }
    }
  });
}

function crearLimitador({ windowMs, limit, message, redisClient, prefix, keyGenerator, skip }) {
  let conexionRedis;
  const store = redisClient
    ? new RedisStore({
      prefix,
      sendCommand: async (...argumentos) => {
        if (!redisClient.isReady) {
          if (!conexionRedis) {
            conexionRedis = (redisClient.isOpen
              ? Promise.resolve()
              : redisClient.connect()
            ).catch((error) => {
              conexionRedis = null;
              throw error;
            });
          }
          await conexionRedis;
        }
        return redisClient.sendCommand(argumentos);
      }
    })
    : undefined;
  return rateLimit({
    windowMs,
    limit,
    ...(keyGenerator ? { keyGenerator } : {}),
    ...(skip ? { skip } : {}),
    ...(store ? { store } : {}),
    standardHeaders: 'draft-6',
    legacyHeaders: false,
    handler(req, res) {
      res.status(429).json({
        code: 'RATE_LIMIT_EXCEEDED',
        message,
        correlationId: req.idCorrelacion || null,
        details: []
      });
    }
  });
}

module.exports = {
  crearCors,
  crearEncabezadosSeguridad,
  crearLimitador,
  obtenerOrigenesPermitidos
};
