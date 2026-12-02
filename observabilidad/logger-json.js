const { AsyncLocalStorage } = require('node:async_hooks');

const contextoAsync = new AsyncLocalStorage();

function ejecutarConContexto(contexto, fn) {
  return contextoAsync.run(contexto, fn);
}

function obtenerContexto() {
  return contextoAsync.getStore() || {};
}

function serializarError(error) {
  if (!(error instanceof Error)) {
    return { name: 'Error', message: String(error) };
  }
  const detalle = { name: error.name, message: error.message };
  if (typeof error.code === 'string') detalle.code = error.code;
  return detalle;
}

function escribir(level, message, fields = {}) {
  const entrada = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...fields
  };
  const { correlationId } = obtenerContexto();
  if (correlationId) entrada.correlationId = correlationId;

  const destino = level === 'error' ? process.stderr : process.stdout;
  destino.write(`${JSON.stringify(entrada)}\n`);
}

const logger = {
  info(message, fields) {
    escribir('info', message, fields);
  },
  warn(message, fields) {
    escribir('warn', message, fields);
  },
  error(message, error, fields = {}) {
    escribir('error', message, {
      ...fields,
      ...(error === undefined ? {} : { error: serializarError(error) })
    });
  }
};

module.exports = { logger, ejecutarConContexto, obtenerContexto };
