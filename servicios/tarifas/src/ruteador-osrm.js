const {
  DependenciaNoDisponible,
  ErrorDeValidacion
} = require('../../viajes/src/dominio/errores/errores');

class RuteadorOSRM {
  constructor({
    baseUrl = process.env.ROUTING_API_URL || 'https://router.project-osrm.org',
    timeoutMs = 8000,
    fetchImpl = globalThis.fetch
  } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new TypeError('fetchImpl debe ser una función');
    }
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.fetchImpl = fetchImpl;
  }

  async route({ origin, destination }) {
    const coordinates = [
      `${origin.longitude},${origin.latitude}`,
      `${destination.longitude},${destination.latitude}`
    ].join(';');
    const url = `${this.baseUrl}/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { signal: controller.signal });
      if (!response.ok) {
        throw new DependenciaNoDisponible(`El servicio de rutas respondió HTTP ${response.status}`);
      }
      let result;
      try {
        result = await response.json();
      } catch {
        throw new DependenciaNoDisponible('El servicio de rutas devolvió una respuesta inválida');
      }

      if (!result || typeof result !== 'object') {
        throw new DependenciaNoDisponible('El servicio de rutas devolvió una respuesta inválida');
      }
      if (result.code === 'NoRoute' || result.code === 'NoSegment') {
        throw new ErrorDeValidacion('No se encontró una ruta vial entre el origen y el destino');
      }
      const route = result.code === 'Ok' ? result.routes?.[0] : null;
      const distanceKm = Number(route?.distance) / 1000;
      const durationMinutes = Number(route?.duration) / 60;
      const coordinatesAreValid = route?.geometry?.type === 'LineString' &&
        Array.isArray(route.geometry.coordinates) &&
        route.geometry.coordinates.length >= 2 &&
        route.geometry.coordinates.every((point) =>
          Array.isArray(point) && point.length >= 2 &&
          Number.isFinite(point[0]) && Number.isFinite(point[1]));
      if (!coordinatesAreValid ||
          !Number.isFinite(distanceKm) || distanceKm < 0 ||
          !Number.isFinite(durationMinutes) || durationMinutes < 0) {
        throw new DependenciaNoDisponible('El servicio de rutas devolvió una ruta inválida');
      }

      return {
        distanceKm,
        durationMinutes,
        geometry: route.geometry
      };
    } catch (error) {
      if (error instanceof DependenciaNoDisponible || error instanceof ErrorDeValidacion) throw error;
      if (controller.signal.aborted) {
        throw new DependenciaNoDisponible('El servicio de rutas no respondió a tiempo');
      }
      throw new DependenciaNoDisponible('No se pudo consultar el servicio de rutas');
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = { RuteadorOSRM };
