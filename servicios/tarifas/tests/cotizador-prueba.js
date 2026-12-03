const { CotizarViaje } = require('../src/cotizar-viaje');

function crearCotizadorDePrueba({ distanceKm = 10, durationMinutes = 20 } = {}) {
  return new CotizarViaje({
    ruteador: {
      route: async ({ origin, destination }) => ({
        distanceKm,
        durationMinutes,
        geometry: {
          type: 'LineString',
          coordinates: [
            [origin.longitude, origin.latitude],
            [destination.longitude, destination.latitude]
          ]
        }
      })
    }
  });
}

module.exports = { crearCotizadorDePrueba };
