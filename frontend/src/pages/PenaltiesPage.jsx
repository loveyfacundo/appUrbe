import { useCallback, useEffect, useState } from 'react';
import { request } from '../services/api.js';
import { dateLabel, money, statusLabel } from '../utils/trips.js';

export default function PenaltiesPage({ session, notify }) {
  const [penalties, setPenalties] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payingTripId, setPayingTripId] = useState('');

  const loadPenalties = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setPenalties(await request('/api/v1/viajes/penalidades', {
        token: session.accessToken
      }));
    } catch (loadError) {
      setError(loadError.message);
      notify(loadError.message, 'error');
    } finally {
      setLoading(false);
    }
  }, [notify, session.accessToken]);

  useEffect(() => {
    loadPenalties();
  }, [loadPenalties]);

  const pagar = async (penalty) => {
    setPayingTripId(penalty.tripId);
    try {
      const actualizada = await request(
        `/api/v1/viajes/penalidades/${encodeURIComponent(penalty.tripId)}/pago`,
        { method: 'POST', token: session.accessToken }
      );
      setPenalties((actuales) => actuales.map((item) =>
        item.tripId === actualizada.tripId ? actualizada : item
      ));
      notify('Pago simulado registrado. No se realizó ningún cargo real.');
    } catch (paymentError) {
      notify(paymentError.message, 'error');
    } finally {
      setPayingTripId('');
    }
  };

  const pendingTotal = penalties
    .filter((penalty) => penalty.status === 'PENDING')
    .reduce((total, penalty) => total + penalty.amount, 0);

  return <section className="card card-pad penalties-page">
    <div className="card-header">
      <div>
        <h2 className="card-title">Mis penalidades</h2>
        <p className="card-subtitle">Consultá tus penalidades pendientes y las que ya registraste como pagadas.</p>
      </div>
      <button className="button button-ghost small-button" type="button" onClick={loadPenalties} disabled={loading}>
        Actualizar
      </button>
    </div>
    <div className="penalties-total">
      <span>Total pendiente</span>
      <strong>{money(pendingTotal)}</strong>
    </div>
    <p className="penalties-demo-note">Los pagos son simulados para la demostración; no se realiza ningún cargo real.</p>
    {loading
      ? <div className="empty-state"><div><strong>Cargando penalidades…</strong></div></div>
      : error
        ? <div className="empty-state"><div><strong>No se pudieron cargar las penalidades.</strong><p>{error}</p></div></div>
        : penalties.length
          ? <div className="penalty-list">{penalties.map((penalty) => {
            const paid = penalty.status === 'PAID';
            const busy = payingTripId === penalty.tripId;
            return <article className="penalty-item" key={penalty.tripId}>
              <div className="penalty-details">
                <div className="penalty-heading">
                  <strong>{money(penalty.amount, penalty.currency)}</strong>
                  <span className={`penalty-state${paid ? ' is-paid' : ' is-pending'}`}>
                    {paid ? 'Pagada' : 'Pendiente'}
                  </span>
                </div>
                <p>{penalty.reason}</p>
                <span className="penalty-meta">
                  Estado al cancelar: {statusLabel(penalty.previousStatus)} · {dateLabel(penalty.createdAt)}
                </span>
                {paid && penalty.paidAt && <span className="penalty-meta">Pago registrado: {dateLabel(penalty.paidAt)}</span>}
              </div>
              {!paid && <button
                className="button button-primary small-button"
                type="button"
                disabled={Boolean(payingTripId)}
                onClick={() => pagar(penalty)}
              >
                {busy ? 'Registrando…' : 'Simular pago'}
              </button>}
            </article>;
          })}</div>
          : <div className="empty-state"><div><span className="empty-icon">✓</span><strong>No tenés penalidades registradas</strong><p>Si se aplica una penalidad, vas a poder consultarla y registrar su pago acá.</p></div></div>}
  </section>;
}
