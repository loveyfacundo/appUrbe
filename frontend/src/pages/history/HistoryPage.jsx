import { useEffect } from 'react';
import { dateLabel, money, statusLabel, TERMINAL_STATUSES } from '../../utils/trips.js';
import { TripCard } from '../../components/trips/TripComponents.jsx';

export default function HistoryPage({ session, history, loadHistory, loadTrip, selectedTrip = null, onCloseSelectedTrip }) {
  useEffect(() => { loadHistory(); }, []);
  const trips = history || [];
  const completedTotals = trips.reduce((totals, item) => {
    if (item.status !== 'COMPLETED' || !Number.isFinite(item.finalAmount)) return totals;
    const currency = item.currency || 'ARS';
    totals[currency] = (totals[currency] || 0) + item.finalAmount;
    return totals;
  }, {});
  const totalLabel = session.user.role === 'chofer' ? 'Total ganado' : 'Total pagado';
  const selectedAmount = selectedTrip
    ? (Number.isFinite(selectedTrip.finalAmount) ? selectedTrip.finalAmount : selectedTrip.estimatedAmount)
    : null;
  return <>
    {selectedTrip && <section className="history-selected" aria-label="Viaje seleccionado">
      <div className="history-selected-heading">
        <div>
          <span className={`status-badge status-${selectedTrip.status && ['NO_DRIVERS_AVAILABLE','CANCELLED','CANCELLED_BY_PASSENGER','CANCELLED_BY_DRIVER','CANCELLED_BY_OPERATOR'].includes(selectedTrip.status) ? 'error' : 'active'}`}>
            {statusLabel(selectedTrip.status)}
          </span>
          <p>{TERMINAL_STATUSES.has(selectedTrip.status)
            ? 'Recorrido guardado'
            : 'Viaje de tu actividad'}
          </p>
        </div>
        {onCloseSelectedTrip && <button className="button button-ghost small-button" type="button" onClick={onCloseSelectedTrip}>Cerrar recorrido</button>}
      </div>
      {selectedAmount != null && <div className="history-selected-fare">
        <span>{selectedTrip.status === 'COMPLETED' ? 'Monto final' : 'Monto estimado'}</span>
        <strong>{money(selectedAmount, selectedTrip.currency)}</strong>
      </div>}
      {TERMINAL_STATUSES.has(selectedTrip.status) && selectedTrip.status !== 'COMPLETED' &&
        <div className="banner"><span>!</span><div><strong>{statusLabel(selectedTrip.status)}</strong>Este viaje no pudo completarse. Podés revisar su origen, destino y recorrido guardado.</div></div>}
      {selectedTrip.cancellation && <div className="history-cancellation">
        <h3>Detalle de cancelación</h3>
        <p><strong>Canceló:</strong> {{
          PASSENGER: 'Pasajero',
          DRIVER: 'Chofer',
          OPERATOR: 'Operador'
        }[selectedTrip.cancellation.actorType] || 'Usuario autorizado'}</p>
        <p><strong>Estado al cancelar:</strong> {statusLabel(selectedTrip.cancellation.previousStatus)}</p>
        <p><strong>Motivo:</strong> {selectedTrip.cancellation.reason}</p>
        <p><strong>Penalidad aplicada:</strong> {money(selectedTrip.cancellation.penaltyAmount, selectedTrip.cancellation.currency)}</p>
        <p><strong>Fecha:</strong> {dateLabel(selectedTrip.cancellation.occurredAt)}</p>
      </div>}
      {selectedTrip.origin?.address && selectedTrip.destination?.address &&
        <div className="history-selected-route" aria-label="Origen y destino">
          <div><span>Origen</span><strong>{selectedTrip.origin.address}</strong></div>
          <span className="history-route-arrow" aria-hidden="true">→</span>
          <div><span>Destino</span><strong>{selectedTrip.destination.address}</strong></div>
        </div>}
      <TripCard trip={selectedTrip} />
    </section>}
    <section className="card card-pad">
    <div className="card-header"><div><h2 className="card-title">Historial reciente</h2><p className="card-subtitle">Los viajes asociados a esta cuenta.</p></div><button className="button button-ghost small-button" type="button" onClick={loadHistory}>Actualizar</button></div>
    {trips.length ? <>
      <div className="history-total">
        <span>{totalLabel} en viajes finalizados</span>
        <strong>{Object.entries(completedTotals).map(([currency, amount]) => money(amount, currency)).join(' · ') || money(0)}</strong>
      </div>
      <div className="history-list">{trips.map((item) => {
        const finalAmount = Number.isFinite(item.finalAmount) ? item.finalAmount : null;
        const estimatedAmount = Number.isFinite(item.estimatedAmount) ? item.estimatedAmount : null;
        const amount = finalAmount ?? estimatedAmount;
        const counterpartName = session.user.role === 'chofer' ? item.passengerName : item.driverName;
        const counterpartLabel = session.user.role === 'chofer' ? 'Pasajero' : 'Chofer';
        return <div className="history-item" key={item.id}>
          <div className="history-route">
            <strong>
              <span>Origen: {item.origin?.address || 'No informado'}</span>
              <span>Destino: {item.destination?.address || 'No informado'}</span>
            </strong>
            <span>{dateLabel(item.updatedAt)} · {statusLabel(item.status)}{counterpartName ? ` · ${counterpartLabel}: ${counterpartName}` : ''}</span>
            {item.cancellation && <span>Penalidad: {money(item.cancellation.penaltyAmount, item.cancellation.currency)} · Motivo: {item.cancellation.reason}</span>}
          </div>
          <div className="history-item-price">
            <strong>{amount == null ? 'Sin precio' : money(amount, item.currency)}</strong>
            {amount != null && <span>{finalAmount == null ? 'Estimación' : 'Monto final'}</span>}
          </div>
          <button className="button button-ghost small-button" type="button" onClick={() => loadTrip(item.id)}>Abrir</button>
        </div>;
      })}</div>
    </> : <div className="empty-state"><div><span className="empty-icon">↻</span><strong>Todavía no hay viajes</strong><p>Cuando completes un recorrido, lo vas a encontrar acá.</p></div></div>}
    </section>
  </>;
}

