export const EMPTY_LOCATION = { latitude: -27.4514, longitude: -58.9866, address: 'Plaza 25 de Mayo, Resistencia' };
export const RESISTENCIA_PRESETS = [
  { label: 'Plaza 25 de Mayo (Centro)', address: 'Plaza 25 de Mayo, Resistencia', latitude: -27.4514, longitude: -58.9866 },
  { label: 'UTN FRRe (French 414)', address: 'French 414, Resistencia, Chaco', latitude: -27.4428, longitude: -58.9792 },
  { label: 'UNNE Campus Resistencia (Las Heras)', address: 'Av. Las Heras 727, Resistencia', latitude: -27.4647, longitude: -58.9795 },
  { label: 'Shopping Sarmiento', address: 'Av. Sarmiento 2600, Resistencia', latitude: -27.4278, longitude: -58.9664 },
  { label: 'Aeropuerto Resistencia', address: 'Ruta 11 Km 1003.5, Resistencia', latitude: -27.4485, longitude: -59.0558 },
  { label: 'Terminal de Ómnibus', address: 'Av. Mac Lean y Av. Malvinas Argentinas', latitude: -27.4655, longitude: -59.0061 },
  { label: 'Domo del Centenario', address: 'Av. de los Inmigrantes 300, Resistencia', latitude: -27.4372, longitude: -58.9748 },
  { label: 'Parque de la Democracia', address: 'Av. Sarmiento 2200, Resistencia', latitude: -27.4326, longitude: -58.9692 }
];
export const TRIP_STEPS = [
  ['REQUESTED', 'Solicitado'],
  ['DISPATCHING', 'Buscando chofer'],
  ['ASSIGNED', 'Chofer asignado'],
  ['DRIVER_ARRIVING', 'En camino'],
  ['IN_PROGRESS', 'En viaje'],
  ['COMPLETED', 'Finalizado']
];
export const TERMINAL_STATUSES = new Set([
  'COMPLETED', 'NO_DRIVERS_AVAILABLE', 'CANCELLED', 'CANCELLED_BY_PASSENGER',
  'CANCELLED_BY_DRIVER', 'CANCELLED_BY_OPERATOR'
]);

export function hasValidLocation(point) {
  if (!point || typeof point.address !== 'string' || !point.address.trim()) return false;
  const latitude = coordinateValue(point.latitude);
  const longitude = coordinateValue(point.longitude);
  return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

function coordinateValue(value) {
  if (value === '' || value === null || value === undefined) return NaN;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : NaN;
}

export function money(amount, currency = 'ARS') {
  return new Intl.NumberFormat('es-AR', {
    style: 'currency',
    currency,
    maximumFractionDigits: 0
  }).format(Number(amount) || 0);
}

export function dateLabel(value) {
  if (!value) return 'Reci?n';
  return new Intl.DateTimeFormat('es-AR', {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(new Date(value));
}

export function statusLabel(status) {
  return ({
    REQUESTED: 'Buscando chofer',
    DISPATCHING: 'Buscando chofer',
    ASSIGNED: 'Chofer asignado',
    DRIVER_ARRIVING: 'Chofer en camino',
    IN_PROGRESS: 'Viaje en curso',
    COMPLETED: 'Viaje finalizado',
    NO_DRIVERS_AVAILABLE: 'Sin choferes disponibles',
    CANCELLED: 'Cancelado',
    CANCELLED_BY_PASSENGER: 'Cancelado por pasajero',
    CANCELLED_BY_DRIVER: 'Cancelado por chofer',
    CANCELLED_BY_OPERATOR: 'Cancelado por operador'
  })[status] || 'Estado actualizado';
}

export function statusTone(status) {
  if (['REQUESTED', 'DISPATCHING'].includes(status)) return 'waiting';
  if (['NO_DRIVERS_AVAILABLE', 'CANCELLED', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_DRIVER'].includes(status)) return 'error';
  return 'active';
}
