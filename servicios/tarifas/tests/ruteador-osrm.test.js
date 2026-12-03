const test = require('node:test');
const assert = require('node:assert/strict');
const { ErrorDeValidacion, DependenciaNoDisponible } = require('../../viajes/src/dominio/errores/errores');
const { RuteadorOSRM } = require('../src/ruteador-osrm');

const origin = { latitude: -27.45, longitude: -58.98 };
const destination = { latitude: -27.46, longitude: -58.97 };
const geometry = {
  type: 'LineString',
  coordinates: [[-58.98, -27.45], [-58.975, -27.455], [-58.97, -27.46]]
};

test('solicita y normaliza distancia, duración y geometría de OSRM', async () => {
  let requestedUrl;
  const router = new RuteadorOSRM({
    baseUrl: 'https://routes.example/',
    fetchImpl: async (url, { signal }) => {
      requestedUrl = url;
      assert.ok(signal instanceof AbortSignal);
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          routes: [{ distance: 12500, duration: 900, geometry }]
        })
      };
    }
  });

  const route = await router.route({ origin, destination });

  assert.match(requestedUrl, /^https:\/\/routes\.example\/route\/v1\/driving\//);
  assert.match(requestedUrl, /overview=full&geometries=geojson&steps=false/);
  assert.equal(route.distanceKm, 12.5);
  assert.equal(route.durationMinutes, 15);
  assert.deepEqual(route.geometry, geometry);
});

test('rechaza origen o destino sin una ruta vial', async () => {
  const router = new RuteadorOSRM({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ code: 'NoRoute', routes: [] })
    })
  });

  await assert.rejects(() => router.route({ origin, destination }), ErrorDeValidacion);
});

test('expone como indisponible un fallo al contactar OSRM', async () => {
  const router = new RuteadorOSRM({
    fetchImpl: async () => {
      throw new Error('network details');
    }
  });

  await assert.rejects(() => router.route({ origin, destination }), DependenciaNoDisponible);
});
