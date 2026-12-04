const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const {
  crearModuloViajes,
  crearComposicionServidor
} = require('../../servicios/viajes/src/composicion');
const { crearServidor } = require('../../servicios/viajes/src/servidor');
const { BloqueadorMemoria } = require('../../servicios/viajes/src/infra/memoria/bloqueador-memoria');
const { PublicadorEventosSimulado } = require('../../servicios/viajes/src/infra/mensajeria/publicador-eventos-simulado');
const { crearCotizadorDePrueba } = require('../../servicios/tarifas/tests/cotizador-prueba');
const { crearTokenParaTest } = require('../../servicios/viajes/tests/test-jwt');

const DIST_DIR = path.resolve(__dirname, '../../frontend/dist');

async function iniciar() {
  const secret = crypto.randomBytes(32).toString('hex');
  process.env.REDIS_URL = '';
  process.env.RABBITMQ_URL = '';

  const dependenciaPasiva = {
    iniciar: async () => {},
    verificar: async () => {},
    cerrar: async () => {}
  };

  const cotizador = crearCotizadorDePrueba({ distanceKm: 3.4, durationMinutes: 9 });
  const modulo = crearModuloViajes({
    cotizador,
    publicador: new PublicadorEventosSimulado(),
    bloqueador: new BloqueadorMemoria(),
    consumidor: dependenciaPasiva,
    despachadorOutbox: dependenciaPasiva
  });
  await modulo.iniciar();

  const composicion = crearComposicionServidor({
    modulo,
    secret,
    cotizador,
    verificadorPostgres: { verificar: async () => {} }
  });

  const app = crearServidor({
    composicion,
    secret,
    rateLimits: {
      identity: { windowMs: 60_000, limit: 1000 },
      login: { windowMs: 60_000, limit: 1000 },
      viajes: { windowMs: 60_000, limit: 1000 },
      tarifas: { windowMs: 60_000, limit: 1000 },
      flota: { windowMs: 60_000, limit: 1000 }
    },
    rateLimitPrefix: `e2e-local:${crypto.randomUUID()}:`
  });
  app.use(express.static(DIST_DIR));

  const servidor = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    servidor.once('listening', resolve);
    servidor.once('error', reject);
  });

  const adminToken = crearTokenParaTest(crypto.randomUUID(), {
    roles: ['administrador'],
    exp: Math.floor(Date.now() / 1000) + 3600
  }, secret);

  const cerrar = async () => {
    await new Promise((resolve) => servidor.close(resolve));
    await composicion.gestorOfertas?.cerrar?.();
    await modulo.cerrar();
  };

  process.on('message', async (msg) => {
    if (msg?.type === 'stop') {
      await cerrar();
      if (process.send) process.send({ type: 'stopped' });
      process.exit(0);
    }
  });

  process.send({
    type: 'ready',
    port: servidor.address().port,
    adminToken
  });
}

iniciar().catch((error) => {
  console.error(error);
  process.exit(1);
});
