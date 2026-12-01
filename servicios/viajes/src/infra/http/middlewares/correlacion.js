const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { ErrorDeValidacion } = require('../../../dominio/errores/errores');
const { validarUuid } = require('../../../dominio/entidades/viaje');
const { logger, ejecutarConContexto } = require('../../../../../../observabilidad/logger-json');

function establecerCorrelacion(req, res, next, { requerido = true } = {}) {
  let idCorrelacion = crypto.randomUUID();
  const recibido = req.get('x-correlation-id');
  let errorCorrelacion;
  try {
    if (recibido) {
      validarUuid(recibido, 'X-Correlation-Id');
      idCorrelacion = recibido;
    } else if (requerido) {
      throw new ErrorDeValidacion('X-Correlation-Id es obligatorio');
    }
  } catch (error) {
    errorCorrelacion = error;
  }

  req.idCorrelacion = idCorrelacion;
  res.set('X-Correlation-Id', idCorrelacion);
  const inicio = performance.now();
  const metodo = req.method;
  const ruta = req.path;

  return ejecutarConContexto({ correlationId: idCorrelacion }, () => {
    res.once('finish', () => {
      logger.info('http.request.completed', {
        method: metodo,
        path: ruta,
        statusCode: res.statusCode,
        durationMs: Number((performance.now() - inicio).toFixed(2))
      });
    });
    return errorCorrelacion ? next(errorCorrelacion) : next();
  });
}

module.exports = { establecerCorrelacion };
