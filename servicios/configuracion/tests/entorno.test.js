const test = require('node:test');
const assert = require('node:assert/strict');
const { validarEntorno } = require('../entorno');

test('rechaza una variable requerida faltante', () => {
  assert.throws(
    () => validarEntorno({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://appurbe:test@127.0.0.1/appurbe_test'
    }),
    (error) => error.code === 'INVALID_ENVIRONMENT' &&
      error.message.includes('JWT_SECRET')
  );
});

test('rechaza secretos demasiado cortos', () => {
  assert.throws(
    () => validarEntorno({
      NODE_ENV: 'test',
      JWT_SECRET: 'corto',
      DATABASE_URL: 'postgresql://appurbe:test@127.0.0.1/appurbe_test'
    }),
    (error) => error.code === 'INVALID_ENVIRONMENT' &&
      error.message.includes('JWT_SECRET')
  );
});

test('rechaza valores inválidos de configuración numérica', () => {
  assert.throws(
    () => validarEntorno({
      NODE_ENV: 'test',
      JWT_SECRET: 'secreto-de-prueba-con-mas-de-32-caracteres',
      PORT: '0',
      LIMITE_CANCELACIONES: '-3'
    }),
    (error) => error.code === 'INVALID_ENVIRONMENT'
  );
});

test('valida la ventana de rate limit de login', () => {
  const entorno = {
    NODE_ENV: 'test',
    JWT_SECRET: 'secreto-de-prueba-con-mas-de-32-caracteres',
    LOGIN_RATE_LIMIT_WINDOW_MS: '120000'
  };
  assert.equal(validarEntorno(entorno).LOGIN_RATE_LIMIT_WINDOW_MS, '120000');
  assert.throws(
    () => validarEntorno({ ...entorno, LOGIN_RATE_LIMIT_WINDOW_MS: '2m' }),
    (error) => error.code === 'INVALID_ENVIRONMENT'
  );
});

test('requiere PostgreSQL, Redis y CORS concretos en producción', () => {
  assert.throws(
    () => validarEntorno({
      NODE_ENV: 'production',
      JWT_SECRET: 'secreto-de-produccion-con-mas-de-32-caracteres',
      DATABASE_URL: 'postgresql://appurbe:secreto@postgres:5432/appurbe',
      REDIS_URL: 'redis://redis:6379',
      CORS_ORIGINS: ''
    }),
    /CORS_ORIGINS/
  );
});
