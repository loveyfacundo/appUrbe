import TripMap from './TripMap.jsx';
import { TRIP_STEPS, dateLabel, money, statusLabel, statusTone } from '../../utils/trips.js';

export { LocationField } from './LocationField.jsx';

export function RoutePreview({ origin, destination, routeGeometry }) {
  const trip = { origin, destination, routeGeometry };
  return <article className="card trip-card route-preview-card" aria-label="Vista previa del recorrido">
    <div className="map-top"><div><h2 className="card-title">Ruta estimada</h2><p className="card-subtitle">Vista previa del recorrido antes de confirmar.</p></div><span className="status-badge">Estimación</span></div>
    <div className="map-canvas" style={{ minHeight: '320px', position: 'relative' }}>
      <TripMap trip={trip} />
    </div>
    <div className="map-legend"><span className="legend-item"><i className="legend-swatch" />Origen</span><span className="legend-item"><i className="legend-swatch legend-swatch-end" />Destino</span></div>
  </article>;
}

export function TripCard({ trip, actions, liveLocation, routeStart, routeEnd, routeLegKey, className = '', showMap = true, showSummary = true }) {
  const finalAmount = trip && Number.isFinite(trip.finalAmount) ? trip.finalAmount : null;
  const estimatedAmount = trip && Number.isFinite(trip.estimatedAmount) ? trip.estimatedAmount : null;
  const amount = finalAmount ?? estimatedAmount;
  return <article className={`card trip-card ${className}`.trim()}>
    <div className="map-top"><div><h2 className="card-title">{showMap ? 'Tu recorrido' : 'Información del viaje'}</h2><p className="card-subtitle">{trip ? trip.driverId ? 'Siguiendo el viaje por calles.' : 'Esperando asignación de chofer.' : 'Mapa de calles activo.'}</p></div><span className={`status-badge${trip ? ` status-${statusTone(trip.status)}` : ''}`}>{trip ? statusLabel(trip.status) : 'Sin viaje activo'}</span></div>
    {showMap && <>
      <div className="map-canvas" style={{ minHeight: '320px', position: 'relative' }}>
        <TripMap trip={trip} liveLocation={liveLocation} routeStart={routeStart} routeEnd={routeEnd} routeLegKey={routeLegKey} />
      </div>
      {trip && <div className="map-legend"><span className="legend-item"><i className="legend-swatch" />Origen</span><span className="legend-item"><i className="legend-swatch legend-swatch-end" />Destino</span>{trip.driverId && <span className="legend-item"><i className="legend-swatch legend-swatch-driver" />Chofer</span>}</div>}
    </>}
    {trip && showSummary ? <div className="trip-summary">
      <div className="trip-summary-top"><code className="trip-id">{trip.id}</code><span className="trip-time">{dateLabel(trip.updatedAt)}</span></div>
      <div className="timeline-viewport"><div className="timeline" style={{ '--timeline-count': TRIP_STEPS.length }} aria-label="Progreso del viaje">{TRIP_STEPS.map(([status, label], index) => {
        const progress = TRIP_STEPS.findIndex(([value]) => value === trip.status);
        const failed = ['NO_DRIVERS_AVAILABLE', 'CANCELLED', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_OPERATOR'].includes(trip.status);
        const done = !failed && progress >= index && progress >= 0;
        return <div key={status} className={`timeline-step${done ? ' is-done' : ''}${progress === index && !failed ? ' is-current' : ''}`}><span className="timeline-point" /><span>{label}</span></div>;
      })}</div></div>
      <div className="trip-summary-top"><span className="card-subtitle">{trip.origin?.address} → {trip.destination?.address}</span><CopyButton value={trip.id} notify={() => {}} /></div>
      {amount != null && <div className="trip-fare-summary">
        <span>{finalAmount == null ? 'Monto estimado' : 'Monto final'}</span>
        <strong>{money(amount, trip.currency)}</strong>
      </div>}
      {(trip.passengerName || trip.driverName || trip.vehicle) && <div className="trip-participant-details">
        {trip.passengerName && <Detail label="Pasajero">{trip.passengerName}</Detail>}
        {trip.driverName && <Detail label="Chofer">{trip.driverName}</Detail>}
        {trip.vehicle && <>
          <Detail label="Vehículo">{[trip.vehicle.brand, trip.vehicle.model, trip.vehicle.year].filter(Boolean).join(' ')}</Detail>
          <Detail label="Patente">{trip.vehicle.plate}</Detail>
        </>}
      </div>}
    </div> : !trip && <div className="empty-state"><div><span className="empty-icon">↗</span><strong>Tu próximo viaje empieza acá</strong><p>Elegí origen y destino en Resistencia para calcular la tarifa.</p></div></div>}
    {trip && actions && <div className="trip-card-actions">{actions}</div>}
  </article>;
}

export function Guidance({ trip }) {
  if (!trip) return <div className="empty-state compact-empty"><div><strong>Seguimiento en tiempo real</strong><p>Al crear un viaje, el estado y la posición se actualizarán aquí.</p></div></div>;
  return <>
    <Detail label="Estado actual">{statusLabel(trip.status)}</Detail>
    <Detail label="Chofer asignado">{trip.driverId ? trip.driverName || 'Asignado' : 'Pendiente'}</Detail>
    <Detail label="Última ubicación">{trip.location ? `${Number(trip.location.latitude).toFixed(4)}, ${Number(trip.location.longitude).toFixed(4)}` : 'Aún no disponible'}</Detail>
    <Detail label="Actualizado">{dateLabel(trip.updatedAt)}</Detail>
    {trip.status === 'NO_DRIVERS_AVAILABLE' && <div className="banner"><span>!</span><div><strong>No pudimos asignarte un chofer</strong>No se encontró un chofer cercano para este viaje. Podés volver a intentarlo en unos minutos.</div></div>}
  </>;
}

export function Detail({ label, children }) {
  return <div className="detail-row"><span>{label}</span><strong>{children}</strong></div>;
}

export function CopyButton({ value, notify }) {
  return <button className="inline-action" type="button" onClick={async () => {
    try {
      await navigator.clipboard.writeText(value);
      notify('ID del viaje copiado.');
    } catch {
      notify(value);
    }
  }}>Copiar ID</button>;
}
