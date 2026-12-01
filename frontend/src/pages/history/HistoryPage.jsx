import { useEffect } from 'react';
import { dateLabel, money, statusLabel } from '../../utils/trips.js';

export default function HistoryPage({ session, history, loadHistory, loadTrip }) {
  useEffect(() => { loadHistory(); }, []);
  const trips = history || [];
  const completedTotals = trips.reduce((totals, item) => {
    if (item.status !== 'COMPLETED' || !Number.isFinite(item.finalAmount)) return totals;
    const currency = item.currency || 'ARS';
    totals[currency] = (totals[currency] || 0) + item.finalAmount;
    return totals;
  }, {});
  const totalLabel = session.user.role === 'chofer' ? 'Total ganado' : 'Total pagado';
  return <section className="card card-pad">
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
          <div className="history-route"><strong>{item.origin?.address} → {item.destination?.address}</strong><span>{dateLabel(item.updatedAt)} · {statusLabel(item.status)}{counterpartName ? ` · ${counterpartLabel}: ${counterpartName}` : ''}</span></div>
          <div className="history-item-price">
            <strong>{amount == null ? 'Sin precio' : money(amount, item.currency)}</strong>
            {amount != null && <span>{finalAmount == null ? 'Estimación' : 'Monto final'}</span>}
          </div>
          <button className="button button-ghost small-button" type="button" onClick={() => loadTrip(item.id)}>Abrir</button>
        </div>;
      })}</div>
    </> : <div className="empty-state"><div><span className="empty-icon">↻</span><strong>Todavía no hay viajes</strong><p>Cuando completes un recorrido, lo vas a encontrar acá.</p></div></div>}
  </section>;
}

