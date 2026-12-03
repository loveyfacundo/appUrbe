export async function fetchRoadGeometry(origin, destination, { signal } = {}) {
  const coordinates = `${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`;
  const url = `https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`;
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`El servicio de rutas respondió HTTP ${response.status}`);
  }
  const result = await response.json();
  const geometry = result?.code === 'Ok' ? result.routes?.[0]?.geometry : null;
  if (!isValidRoadGeometry(geometry)) throw new Error('No se encontró una ruta vial válida');
  return geometry;
}

export function isValidRoadGeometry(geometry) {
  return geometry?.type === 'LineString' &&
    Array.isArray(geometry.coordinates) &&
    geometry.coordinates.length >= 2 &&
    geometry.coordinates.every((point) => Array.isArray(point) &&
      Number.isFinite(point[0]) &&
      Number.isFinite(point[1]) &&
      Math.abs(point[0]) <= 180 &&
      Math.abs(point[1]) <= 90);
}
