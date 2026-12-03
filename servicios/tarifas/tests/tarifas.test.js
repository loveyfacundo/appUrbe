const test = require('node:test');
const assert = require('node:assert/strict');
const { calcularTarifa, haversineKm } = require('../src/calcular-tarifa');
const { CotizarViaje } = require('../src/cotizar-viaje');
const { ErrorDeValidacion } = require('../../viajes/src/dominio/errores/errores');

test('la distancia cero usa la tarifa base y la misma función sirve al monto final', () => {
  const estimacion = calcularTarifa({ distanciaKm: 0, tiempoMinutos: 0 });
  const final = calcularTarifa({ distanciaKm: 0, tiempoMinutos: 0 });
  assert.equal(estimacion.amount, 500);
  assert.deepEqual(final, estimacion);
});

test('la tarifa normal y el límite de distancia aplican los parámetros del servidor', () => {
  assert.equal(calcularTarifa({ distanciaKm: 10, tiempoMinutos: 20 }).amount, 3100);
  assert.equal(calcularTarifa({ distanciaKm: 100, tiempoMinutos: 10 }).amount, 20800);
});

test('rechaza una distancia real superior al máximo configurado', () => {
  assert.throws(
    () => calcularTarifa({ distanciaKm: 100.01, tiempoMinutos: 10 }),
    ErrorDeValidacion
  );
});

test('cotización usa distancia, duración y geometría de la ruta vial del servidor', async () => {
  const fija = new Date('2026-11-19T18:00:00.000Z');
  const origin = { latitude: -34.6037, longitude: -58.3816, address: 'Obelisco' };
  const destination = { latitude: -34.6158, longitude: -58.4333, address: 'Palermo' };
  const geometry = {
    type: 'LineString',
    coordinates: [[origin.longitude, origin.latitude], [destination.longitude, destination.latitude]]
  };
  const cotizador = new CotizarViaje({
    ahora: () => fija,
    ruteador: {
      route: async () => ({ distanceKm: 10, durationMinutes: 20, geometry })
    }
  });
  const cotizacion = await cotizador.ejecutar({ origin, destination });
  assert.ok(cotizacion.quoteId);
  assert.equal(cotizacion.distanceKm, 10);
  assert.equal(cotizacion.estimatedMinutes, 20);
  assert.equal(cotizacion.amount, 3100);
  assert.deepEqual(cotizacion.routeGeometry, geometry);
  assert.equal(cotizacion.currency, 'ARS');
  assert.equal(cotizacion.expiresAt, '2026-11-19T18:05:00.000Z');
  assert.deepEqual(cotizador.obtenerCotizacion(cotizacion.quoteId, {
    origin,
    destination
  }), cotizacion);
  assert.throws(() => cotizador.obtenerCotizacion(cotizacion.quoteId, {
    origin,
    destination
  }), /venció o ya fue utilizada/);
  assert.ok(haversineKm(
    { latitude: -34.6037, longitude: -58.3816 },
    { latitude: -34.6037, longitude: -58.3816 }
  ) === 0);
});
