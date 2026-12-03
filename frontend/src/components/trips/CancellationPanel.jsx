import { useState } from 'react';
import { request } from '../../services/api.js';
import { money } from '../../utils/trips.js';

const PASSENGER_CANCELLABLE = new Set([
  'REQUESTED',
  'DISPATCHING',
  'ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED'
]);
const DRIVER_CANCELLABLE = new Set([
  'ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS'
]);

export default function CancellationPanel({
  session,
  trip,
  policy,
  policyError,
  notify,
  onCancelled
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const role = session.user.role;
  const canCancel = role === 'pasajero'
    ? PASSENGER_CANCELLABLE.has(trip?.status)
    : role === 'chofer' && DRIVER_CANCELLABLE.has(trip?.status);

  if (!canCancel) return null;

  const penaltyApplies = role === 'pasajero' && trip.status === 'DRIVER_ARRIVED';
  const penalty = policy?.passengerPenaltyAtDriverArrived;

  async function submit(event) {
    event.preventDefault();
    const trimmedReason = reason.trim();
    if (trimmedReason.length < 3) {
      notify('Escribí un motivo de al menos 3 caracteres.', 'error');
      return;
    }

    setBusy(true);
    try {
      const cancelledTrip = await request(
        `/api/v1/viajes/${encodeURIComponent(trip.id)}/cancelacion`,
        {
          method: 'POST',
          token: session.accessToken,
          body: { reason: trimmedReason }
        }
      );
      onCancelled(cancelledTrip);
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return <section className="card card-pad cancellation-panel" aria-label="Cancelar viaje">
    <div className="card-header">
      <div>
        <span className="step-label">GESTIÓN DEL VIAJE</span>
        <h2 className="card-title" style={{ marginTop: 7 }}>Cancelación y penalización</h2>
        <p className="card-subtitle">La solicitud se valida con el estado actual del viaje.</p>
      </div>
    </div>
    <div className={`cancellation-policy${penaltyApplies ? ' is-warning' : ''}`} role="note">
      {role === 'pasajero'
        ? penaltyApplies
          ? penalty == null
            ? 'Cuando el chofer marca que llegó puede aplicarse una penalidad. Cargando el importe vigente…'
            : `Si cancelás ahora, se aplicará una penalidad de ${money(penalty)}.`
          : 'En este estado no se aplica penalidad económica al pasajero.'
        : 'El chofer no recibe penalidad económica por cancelar; la cancelación sí cuenta para el límite de la cuenta.'}
    </div>
    {policy ? <p className="cancellation-limit">
      Límite: {policy.maxCancellations} cancelaciones cada {policy.periodDays} días. Al excederlo, la cuenta se bloquea por {policy.blockHours} horas.
    </p> : <p className="cancellation-limit" role="status">
      {policyError
        ? 'No se pudieron cargar las reglas. Recargá la página para consultar la política vigente.'
        : 'Cargando las reglas vigentes de cancelación…'}
    </p>}
    <form onSubmit={submit}>
      <label className="field" htmlFor={`cancellation-reason-${trip.id}`}>
        <span>Motivo</span>
        <textarea
          id={`cancellation-reason-${trip.id}`}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          minLength={3}
          maxLength={500}
          required
          placeholder="Contanos por qué cancelás"
          rows={2}
        />
      </label>
      <button className="button button-danger button-wide" type="submit" disabled={busy || reason.trim().length < 3 || (penaltyApplies && !policy)}>
        {busy ? 'Cancelando…' : 'Cancelar viaje'}
      </button>
    </form>
  </section>;
}
