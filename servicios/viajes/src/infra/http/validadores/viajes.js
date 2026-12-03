const { ErrorDeValidacion } = require('../../../dominio/errores/errores');
const { ESTADOS, validarUuid } = require('../../../dominio/entidades/viaje');
const { compilarEsquema } = require('./validar-esquema');

const validarSolicitud = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['origin', 'destination'],
  properties: {
    quoteId: { type: 'string', format: 'uuid' },
    origin: { $ref: '#/$defs/location' },
    destination: { $ref: '#/$defs/location' },
    scheduledAt: {
      anyOf: [
        { type: 'string', format: 'date-time' },
        { type: 'null' }
      ]
    }
  },
  $defs: {
    location: {
      type: 'object',
      additionalProperties: false,
      required: ['latitude', 'longitude', 'address'],
      properties: {
        latitude: { type: 'number', minimum: -90, maximum: 90 },
        longitude: { type: 'number', minimum: -180, maximum: 180 },
        address: { type: 'string', minLength: 3, maxLength: 200, pattern: '\\S' }
      }
    }
  }
});

const validarCancelacionEsquema = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['reason'],
  properties: {
    reason: { type: 'string', minLength: 3, maxLength: 500, pattern: '\\S' }
  }
});

const validarActualizacionEsquema = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['status'],
  properties: {
    status: { type: 'string', enum: [...new Set(Object.values(ESTADOS))] },
    distanceKm: { type: 'number', minimum: 0, maximum: 100 },
    durationMinutes: { type: 'number', minimum: 0, maximum: 1440 }
  }
});

const validarRespuestaOfertaEsquema = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['accept'],
  properties: { accept: { type: 'boolean' } }
});

function validarClaveIdempotencia(valor) {
  if (!valor) throw new ErrorDeValidacion('Idempotency-Key es obligatorio');
  try {
    validarUuid(valor, 'Idempotency-Key');
  } catch {
    throw new ErrorDeValidacion('Idempotency-Key debe ser un UUID válido');
  }
}

function validarSolicitudViaje(body) {
  validarSolicitud(body);
  for (const [campo, ubicacion] of [
    ['origin', body.origin],
    ['destination', body.destination]
  ]) {
    if (ubicacion.address.trim().length < 3) {
      throw new ErrorDeValidacion(`${campo}.address debe tener entre 3 y 200 caracteres`);
    }
  }
}

function validarCancelacion(body) {
  validarCancelacionEsquema(body);
  if (body.reason.trim().length < 3) {
    throw new ErrorDeValidacion('reason debe tener entre 3 y 500 caracteres');
  }
}

function validarActualizacionEstado(body) {
  return validarActualizacionEsquema(body);
}

function validarRespuestaOferta(body) {
  return validarRespuestaOfertaEsquema(body);
}

module.exports = {
  validarClaveIdempotencia,
  validarSolicitudViaje,
  validarCancelacion,
  validarActualizacionEstado,
  validarRespuestaOferta
};
