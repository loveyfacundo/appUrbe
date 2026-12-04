const test = require('node:test');
const assert = require('node:assert/strict');
const {
  detectarPuntoDeDegradacion,
  leerModo,
  parsearEscalones,
  percentil,
  resumirMuestras
} = require('./carga-y-estres');

test('percentil y resumirMuestras calculan latencias, throughput y errores críticos', () => {
  assert.equal(percentil([], 0.95), 0);
  assert.equal(percentil([10, 20, 30, 40, 50], 0.95), 50);

  const resumen = resumirMuestras([
    { operacion: 'GET /health', status: 200, latenciaMs: 4, errorRed: false },
    { operacion: 'GET /health', status: 200, latenciaMs: 8, errorRed: false },
    { operacion: 'POST /tarifas/estimacion', status: 429, latenciaMs: 12, errorRed: false },
    { operacion: 'POST /viajes', status: 500, latenciaMs: 30, errorRed: false },
    { operacion: 'POST /viajes', status: 0, latenciaMs: 100, errorRed: true }
  ], 2);

  assert.equal(resumen.requests, 5);
  assert.equal(resumen.ok, 2);
  assert.equal(resumen.rateLimited429, 1);
  assert.equal(resumen.serverOrNetworkErrors, 2);
  assert.equal(resumen.criticalErrorRatePercent, 40);
  assert.equal(resumen.throughputPerSecond, 2.5);
  assert.equal(resumen.latencyMs.min, 4);
  assert.equal(resumen.latencyMs.max, 100);
  assert.equal(resumen.endpoints['POST /viajes'].serverErrors, 2);
});

test('parsearEscalones, leerModo y detectarPuntoDeDegradacion validan configuración y umbrales', () => {
  assert.deepEqual(parsearEscalones('5, 15, 40'), [5, 15, 40]);
  assert.throws(() => parsearEscalones('abc'), /STRESS_STAGES inválido/);
  assert.equal(leerModo(['--mode=stress']), 'stress');
  assert.throws(() => leerModo(['--mode=invalido']), /Modo inválido/);

  const degradacion = detectarPuntoDeDegradacion([
    { esCooldown: false, vus: 10, latencyMs: { p95: 40 }, server: { eventLoopLagP99Ms: 12 }, criticalErrorRatePercent: 0 },
    { esCooldown: false, vus: 100, latencyMs: { p95: 620 }, server: { eventLoopLagP99Ms: 25 }, criticalErrorRatePercent: 0 },
    { esCooldown: true, vus: 5, latencyMs: { p95: 15 }, server: { eventLoopLagP99Ms: 10 }, criticalErrorRatePercent: 0 }
  ]);
  assert.deepEqual(degradacion, {
    vus: 100,
    reasons: ['p95=620ms > 500ms']
  });
});
