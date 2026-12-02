const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats(ajv);

const enteroPositivo = {
  type: 'string',
  pattern: '^[1-9][0-9]*$'
};
const enteroNoNegativo = {
  type: 'string',
  pattern: '^(0|[1-9][0-9]*)$'
};

const esquema = {
  type: 'object',
  properties: {
    NODE_ENV: { enum: ['development', 'test', 'production'] },
    PORT: enteroPositivo,
    HOST: { type: 'string', minLength: 1 },
    JWT_SECRET: { type: 'string', minLength: 32 },
    DATABASE_URL: { type: 'string', minLength: 1 },
    REDIS_URL: { type: 'string', minLength: 1 },
    RABBITMQ_URL: { type: 'string', minLength: 1 },
    CORS_ORIGINS: { type: 'string' },
    IDENTITY_BOOTSTRAP_TOKEN: { type: 'string', minLength: 16 },
    PENALIDAD_CANCELACION_LLEGADA_ARS: enteroNoNegativo,
    LIMITE_CANCELACIONES: enteroPositivo,
    PERIODO_CANCELACIONES_DIAS: enteroPositivo,
    BLOQUEO_CANCELACIONES_HORAS: enteroPositivo,
    LOGIN_RATE_LIMIT_WINDOW_MS: enteroPositivo,
    OFFER_TTL_SECONDS: { type: 'string', pattern: '^(1[5-9]|2[0-9]|30)$' },
    OTEL_ENABLED: { enum: ['true', 'false'] }
  },
  required: ['JWT_SECRET'],
  additionalProperties: true
};

const validar = ajv.compile(esquema);

function cargarArchivoEntorno(ruta = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(ruta)) return false;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const entrada = linea.trim();
    if (!entrada || entrada.startsWith('#')) continue;
    const separador = entrada.indexOf('=');
    if (separador < 1) continue;
    const clave = entrada.slice(0, separador).trim();
    if (process.env[clave] !== undefined) continue;
    let valor = entrada.slice(separador + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) ||
        (valor.startsWith("'") && valor.endsWith("'"))) {
      valor = valor.slice(1, -1);
    }
    process.env[clave] = valor;
  }
  return true;
}

function describirError(error) {
  const campo = error.instancePath
    ? error.instancePath.replace(/^\//, '').replace(/\//g, '.')
    : (error.params?.missingProperty || 'entorno');
  if (error.keyword === 'required') return `Variable requerida: ${error.params.missingProperty}`;
  if (error.keyword === 'enum') return `Variable ${campo} tiene un valor inválido: ${error.params.allowedValues.join(', ')}`;
  if (error.keyword === 'pattern') return `Variable ${campo} tiene un formato o rango inválido`;
  if (error.keyword === 'minLength') return `Variable ${campo} no puede estar vacía o es demasiado corta`;
  return `Variable ${campo} no cumple el esquema de configuración`;
}

function validarEntorno(entorno = process.env) {
  const datos = { ...entorno };
  datos.NODE_ENV = datos.NODE_ENV || 'development';
  datos.PORT = datos.PORT === undefined ? '3000' : String(datos.PORT);
  datos.HOST = datos.HOST || '0.0.0.0';
  if (!validar(datos)) {
    const mensajes = (validar.errors || []).map(describirError);
    const error = new Error(`Configuración inválida:\n- ${mensajes.join('\n- ')}`);
    error.code = 'INVALID_ENVIRONMENT';
    throw error;
  }
  if (datos.NODE_ENV === 'production' && !datos.DATABASE_URL) {
    throw new Error('Configuración inválida:\n- Variable requerida: DATABASE_URL');
  }
  if (datos.NODE_ENV === 'production' && !datos.REDIS_URL) {
    throw new Error('Configuración inválida:\n- Variable requerida: REDIS_URL');
  }
  if (datos.NODE_ENV === 'production' && datos.CORS_ORIGINS === '') {
    throw new Error('Configuración inválida:\n- CORS_ORIGINS no puede estar vacío en producción');
  }
  return datos;
}

module.exports = {
  cargarArchivoEntorno,
  validarEntorno,
  esquema
};
