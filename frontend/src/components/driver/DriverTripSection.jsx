import { TripCard } from '../trips/TripComponents.jsx';
import CancellationPanel from '../trips/CancellationPanel.jsx';
import OfferExpiryCard, { isOfferExpired } from './OfferExpiryCard.jsx';
import { statusLabel } from '../../utils/trips.js';

export default function DriverTripSection({
  driverTrip,
  offer,
  busy,
  offerExpired,
  onOfferExpired,
  onAcceptOffer,
  onRejectOffer,
  onAdvance,
  sharing,
  locationMode,
  onToggleDemoLocation,
  onStartGps,
  offerStatusTitle,
  offerStatusMessage,
  session,
  notify,
  cancellationPolicy,
  cancellationPolicyError,
  onTripCancelled
}) {
  const tripAction = driverTrip && ({
    ASSIGNED: ['Ya estoy en camino', 'DRIVER_ARRIVING'],
    DRIVER_ARRIVING: ['Marcar que llegué', 'DRIVER_ARRIVED'],
    DRIVER_ARRIVED: ['Iniciar viaje', 'IN_PROGRESS'],
    IN_PROGRESS: ['Finalizar viaje', 'COMPLETED']
  })[driverTrip.status];

  return <section className="card card-pad">
    <div className="card-header"><div><span className="step-label">OFERTAS Y VIAJE</span><h2 className="card-title" style={{ marginTop: 7 }}>{driverTrip ? 'Tu viaje actual' : 'Ofertas disponibles'}</h2><p className="card-subtitle">{driverTrip ? 'El punto de recogida y tu ubicación en vivo.' : 'Las ofertas dirigidas a vos aparecerán acá.'}</p></div></div>
    {offer && <div className="driver-current-trip">
      <OfferExpiryCard offer={offer.offer} origin={offer.trip.origin?.address} destination={offer.trip.destination?.address} passengerName={offer.trip.passengerName} estimatedAmount={offer.trip.estimatedAmount} currency={offer.trip.currency} onExpired={onOfferExpired} />
      <div className="location-buttons">
        <button className="button button-primary" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={onAcceptOffer}>{busy ? 'Procesando…' : 'Aceptar oferta'}</button>
        <button className="button button-ghost" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={onRejectOffer}>Rechazar</button>
      </div>
    </div>}
    {driverTrip ? <div className="driver-current-trip">
      <div className="banner banner-success"><span>✓</span><div><strong>{statusLabel(driverTrip.status)}</strong>{driverTrip.origin?.address} → {driverTrip.destination?.address}</div></div>
      <TripCard
        trip={driverTrip}
        actions={tripAction && <button className="button button-primary" type="button" onClick={onAdvance}>{tripAction[0]} →</button>}
      />
      <CancellationPanel
        session={session}
        trip={driverTrip}
        policy={cancellationPolicy}
        policyError={cancellationPolicyError}
        notify={notify}
        onCancelled={onTripCancelled}
      />
      {driverTrip.status !== 'COMPLETED' && <div className="location-actions">
        <span>{sharing ? locationMode === 'gps' ? 'Compartiendo GPS en tiempo real.' : 'Posición simulada cada 3 segundos.' : 'Compartí GPS real o simulá el recorrido.'}</span>
        <div className="location-buttons">
          <button className="button button-ghost small-button" type="button" onClick={onToggleDemoLocation}>{sharing && locationMode === 'demo' ? 'Detener simulación' : 'Simular recorrido'}</button>
          <button className="button button-ghost small-button" type="button" onClick={onStartGps}>{sharing && locationMode === 'gps' ? 'Detener GPS' : 'Usar GPS'}</button>
        </div>
      </div>}
    </div> : !offer && <div className="empty-state"><div><span className="empty-icon">↗</span><strong>{offerStatusTitle}</strong><p>{offerStatusMessage}</p></div></div>}
  </section>;
}
