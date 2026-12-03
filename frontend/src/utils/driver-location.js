export function accumulateTripLocation(metrics, tripId, coordinates) {
  if (!metrics || metrics.tripId !== tripId) return;
  const latitude = Number(coordinates.latitude);
  const longitude = Number(coordinates.longitude);
  const accuracy = Number(coordinates.accuracy);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      (Number.isFinite(accuracy) && accuracy > 50)) return;

  const current = { latitude, longitude, recordedAt: Date.now() };
  if (metrics.lastPosition) {
    const elapsedSeconds = (current.recordedAt - metrics.lastPosition.recordedAt) / 1000;
    const distanceKm = haversineKm(metrics.lastPosition, current);
    if (elapsedSeconds > 0) {
      const speedKmh = distanceKm / elapsedSeconds * 3600;
      if (speedKmh <= 160 && distanceKm >= 0.005) metrics.distanceKm += distanceKm;
    }
  }
  metrics.lastPosition = current;
}

export function getTripMeasurements(metrics, tripId) {
  if (!metrics || metrics.tripId !== tripId) return null;
  const durationMinutes = Math.max(0, (Date.now() - metrics.startedAt) / 60000);
  return {
    ...(metrics.distanceKm > 0 ? { distanceKm: Number(metrics.distanceKm.toFixed(3)) } : {}),
    durationMinutes: Number(durationMinutes.toFixed(2))
  };
}

export function haversineKm(origin, destination) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(destination.latitude - origin.latitude);
  const longitudeDelta = radians(destination.longitude - origin.longitude);
  const latitudeOrigin = radians(origin.latitude);
  const latitudeDestination = radians(destination.latitude);
  const value = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(latitudeOrigin) * Math.cos(latitudeDestination) *
    Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

export function buildRouteSegments(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return [];
  let distanceKm = 0;
  const segments = [];
  for (let index = 1; index < coordinates.length; index += 1) {
    const start = { longitude: coordinates[index - 1][0], latitude: coordinates[index - 1][1] };
    const end = { longitude: coordinates[index][0], latitude: coordinates[index][1] };
    const segmentDistanceKm = haversineKm(start, end);
    if (segmentDistanceKm === 0) continue;
    distanceKm += segmentDistanceKm;
    segments.push({ start, end, segmentDistanceKm, endDistanceKm: distanceKm });
  }
  return segments;
}

export function pointAtRouteProgress(segments, progress) {
  const targetDistanceKm = segments[segments.length - 1].endDistanceKm * progress;
  const segment = segments.find((candidate) => targetDistanceKm <= candidate.endDistanceKm) || segments[segments.length - 1];
  const startDistanceKm = segment.endDistanceKm - segment.segmentDistanceKm;
  const segmentProgress = (targetDistanceKm - startDistanceKm) / segment.segmentDistanceKm;
  return {
    latitude: segment.start.latitude + (segment.end.latitude - segment.start.latitude) * segmentProgress,
    longitude: segment.start.longitude + (segment.end.longitude - segment.start.longitude) * segmentProgress
  };
}
