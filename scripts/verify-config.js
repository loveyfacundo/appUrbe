const { validarEntorno } = require('../servicios/configuracion/entorno');

for (const [clave, valor] of Object.entries({
  NODE_ENV: 'test',
  JWT_SECRET: 'secreto-de-prueba-con-32-caracteres-minimo',
  DATABASE_URL: 'postgresql://appurbe:test@127.0.0.1:55432/appurbe_test',
  REDIS_URL: 'redis://127.0.0.1:6379',
  RABBITMQ_URL: 'amqp://appurbe:appurbe@127.0.0.1:5672'
})) {
  process.env[clave] = valor;
}

try {
  validarEntorno();
  delete process.env.JWT_SECRET;
  validarEntorno();
  throw new Error('La prueba debía rechazar JWT_SECRET faltante');
} catch (error) {
  if (error.code !== 'INVALID_ENVIRONMENT' &&
      !error.message.includes('Variable requerida: JWT_SECRET')) {
    throw error;
  }
  console.log(JSON.stringify({
    event: 'configuration_validation_ok',
    missingVariable: 'JWT_SECRET',
    exitBehavior: 'El proceso rechaza el arranque'
  }));
}
