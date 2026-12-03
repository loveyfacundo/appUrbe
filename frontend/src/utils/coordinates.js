export function toCoordinate(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : NaN;
}
