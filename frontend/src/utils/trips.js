export const EMPTY_LOCATION = { latitude: -27.4514, longitude: -58.9866, address: 'Plaza 25 de Mayo, Resistencia' };
export const RESISTENCIA_PRESETS = [
  { label: 'Plaza 25 de Mayo (Centro)', address: 'Plaza 25 de Mayo, Resistencia', latitude: -27.4514, longitude: -58.9866 },
  { label: 'UTN FRRe (French 414)', address: 'Universidad Tecnológica Nacional - Facultad Regional Resistencia, French 414, Resistencia', latitude: -27.4512309, longitude: -58.9790529 },
  { label: 'UNNE Campus Resistencia (Las Heras)', address: 'Campus UNNE Resistencia, Av. Las Heras 727, Resistencia', latitude: -27.4630376, longitude: -58.9853623 },
  { label: 'Shopping Sarmiento', address: 'Sarmiento Shopping Mall, Av. Sarmiento, Resistencia', latitude: -27.4315884, longitude: -58.9630589 },
  { label: 'Aeropuerto Resistencia', address: 'Aeropuerto Internacional Resistencia, Fontana, Chaco', latitude: -27.4476154, longitude: -59.0537771 },
  { label: 'Terminal de Ómnibus', address: 'Estación Terminal de Ómnibus, Cristófani, Resistencia', latitude: -27.456177, longitude: -59.0224481 },
  { label: 'Domo del Centenario', address: 'Domo del Centenario Zitto Segovia, Rampa, Resistencia', latitude: -27.4369324, longitude: -58.9807971 },
  { label: 'Parque de la Democracia', address: 'Parque de la Democracia y la Juventud, Resistencia', latitude: -27.4327669, longitude: -58.9700838 }
];
export const TRIP_STEPS = [
  ['REQUESTED', 'Solicitado'],
  ['DISPATCHING', 'Buscando chofer'],
  ['ASSIGNED', 'Chofer asignado'],
  ['DRIVER_ARRIVING', 'En camino'],
  ['DRIVER_ARRIVED', 'Chofer llegó'],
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
    DRIVER_ARRIVED: 'Chofer llegó',
    IN_PROGRESS: 'Viaje en curso',
    COMPLETED: 'Viaje finalizado',
    NO_DRIVERS_AVAILABLE: 'Sin asignación',
    CANCELLED: 'Cancelado',
    CANCELLED_BY_PASSENGER: 'Cancelado por pasajero',
    CANCELLED_BY_DRIVER: 'Cancelado por chofer',
    CANCELLED_BY_OPERATOR: 'Cancelado por operador'
  })[status] || 'Estado actualizado';
}

export function statusTone(status) {
  if (['REQUESTED', 'DISPATCHING'].includes(status)) return 'waiting';
  if (['NO_DRIVERS_AVAILABLE', 'CANCELLED', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_OPERATOR'].includes(status)) return 'error';
  return 'active';
}
