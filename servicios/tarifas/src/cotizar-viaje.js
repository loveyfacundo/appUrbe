const crypto = require('node:crypto');
const {
  ConflictoDeEstado,
  ErrorDeValidacion
} = require('../../viajes/src/dominio/errores/errores');
const { calcularTarifa } = require('./calcular-tarifa');
const { RuteadorOSRM } = require('./ruteador-osrm');

class CotizarViaje {
  constructor({ ruteador = new RuteadorOSRM(), vigenciaMs = 5 * 60 * 1000, ahora = () => new Date() } = {}) {
    this.ruteador = ruteador;
    this.vigenciaMs = vigenciaMs;
    this.ahora = ahora;
    this.cotizaciones = new Map();
  }

  async ejecutar({ origin, destination }) {
    if (!origin || !destination) {
      throw new ErrorDeValidacion('origin y destination son obligatorios');
    }
    const ruta = await this.ruteador.route({ origin, destination });
    const distanceKm = Number(ruta.distanceKm.toFixed(3));
    const estimatedMinutes = Number(ruta.durationMinutes.toFixed(1));
    const tarifa = calcularTarifa({
      distanciaKm: distanceKm,
      tiempoMinutos: estimatedMinutes
    });
    const emitidaEn = this.ahora();
    const cotizacion = {
      quoteId: crypto.randomUUID(),
      origin,
      destination,
      distanceKm,
      estimatedMinutes,
      routeGeometry: ruta.geometry,
      amount: tarifa.amount,
      currency: tarifa.currency,
      issuedAt: emitidaEn.toISOString(),
      expiresAt: new Date(emitidaEn.getTime() + this.vigenciaMs).toISOString()
    };
    this._guardarCotizacion(cotizacion);
    return cotizacion;
  }

  obtenerCotizacion(quoteId, { origin, destination }) {
    const cotizacion = this.cotizaciones.get(quoteId);
    if (!cotizacion || Date.parse(cotizacion.expiresAt) <= this.ahora().getTime()) {
      this.cotizaciones.delete(quoteId);
      throw new ConflictoDeEstado('La cotización venció o ya fue utilizada; calculá una nueva estimación');
    }
    const mismaUbicacion = (guardada, actual) =>
      guardada.latitude === actual.latitude && guardada.longitude === actual.longitude;
    if (!mismaUbicacion(cotizacion.origin, origin) ||
        !mismaUbicacion(cotizacion.destination, destination)) {
      throw new ConflictoDeEstado('La cotización no corresponde a estos puntos de viaje');
    }
    this.cotizaciones.delete(quoteId);
    return cotizacion;
  }

  _guardarCotizacion(cotizacion) {
    const ahora = this.ahora().getTime();
    for (const [quoteId, existente] of this.cotizaciones) {
      if (Date.parse(existente.expiresAt) <= ahora) this.cotizaciones.delete(quoteId);
    }
    while (this.cotizaciones.size >= 1000) {
      this.cotizaciones.delete(this.cotizaciones.keys().next().value);
    }
    this.cotizaciones.set(cotizacion.quoteId, cotizacion);
  }
}

module.exports = { CotizarViaje };
