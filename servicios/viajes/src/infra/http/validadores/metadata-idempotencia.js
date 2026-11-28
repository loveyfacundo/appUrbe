const crypto = require('node:crypto');
const { ErrorDeValidacion } = require('../../../dominio/errores/errores');
const { validarUuid } = require('../../../dominio/entidades/viaje');

function crearMetadataIdempotencia(req, { operacion, actorId, datos }) {
  const claveRecibida = req.get('idempotency-key');
  if (!claveRecibida) {
    throw new ErrorDeValidacion('Idempotency-Key es obligatorio');
  }
  try {
    validarUuid(claveRecibida, 'Idempotency-Key');
  } catch {
    throw new ErrorDeValidacion('Idempotency-Key debe ser un UUID válido');
  }

  const huella = crypto.createHash('sha256')
    .update(JSON.stringify({ operacion, actorId, datos }))
    .digest('hex');
  return {
    clave: `${operacion}:${actorId || 'public'}:${claveRecibida}`,
    huella,
    tiempoVidaMs: 24 * 60 * 60 * 1000
  };
}

module.exports = { crearMetadataIdempotencia };
