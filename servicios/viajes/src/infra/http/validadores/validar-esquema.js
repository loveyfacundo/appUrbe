const Ajv = require('ajv');
const addFormats = require('ajv-formats');
const { ErrorDeValidacion } = require('../../../dominio/errores/errores');

const ajv = new Ajv({
  allErrors: true,
  strict: true
});
addFormats(ajv);

function compilarEsquema(esquema) {
  const validar = ajv.compile(esquema);
  return (valor, campo = 'body') => {
    if (validar(valor)) return valor;
    throw new ErrorDeValidacion(
      `${campo} no cumple el esquema esperado`,
      (validar.errors || []).map((error) => ({
        campo: `${campo}${error.instancePath}`,
        regla: error.keyword
      }))
    );
  };
}

module.exports = { compilarEsquema };
