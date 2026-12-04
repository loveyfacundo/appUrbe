import { TripCard } from '../trips/TripComponents.jsx';
import CancellationPanel from '../trips/CancellationPanel.jsx';
import OfferExpiryCard, { isOfferExpired } from './OfferExpiryCard.jsx';

export default function DriverTripSection({
  driverTrip,
  offers = [],
  busy,
  expiredOfferIds = new Set(),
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
  demoSpeedKmh,
  onDemoSpeedChange,
  session,
  notify,
  cancellationPolicy,
  cancellationPolicyError,
  onTripCancelled,
  liveLocation
}) {
  const tripAction = driverTrip && ({
    ASSIGNED: ['Ya estoy en camino', 'DRIVER_ARRIVING'],
    DRIVER_ARRIVING: ['Marcar que llegué', 'DRIVER_ARRIVED'],
    DRIVER_ARRIVED: ['Iniciar viaje', 'IN_PROGRESS'],
    IN_PROGRESS: ['Finalizar viaje', 'COMPLETED']
  })[driverTrip.status];

  return <section className="card card-pad">
    <div className="card-header"><div><span className="step-label">OFERTAS Y VIAJE</span><h2 className="card-title" style={{ marginTop: 7 }}>{driverTrip ? 'Tu viaje actual' : 'Ofertas disponibles'}</h2><p className="card-subtitle">{driverTrip ? 'El punto de recogida y tu ubicación en vivo.' : offers.length ? `${offers.length} ${offers.length === 1 ? 'oferta disponible' : 'ofertas disponibles'}.` : 'Las ofertas dirigidas a vos aparecerán acá.'}</p></div>{tripAction && <button className="button button-primary driver-next-action" type="button" onClick={onAdvance}>{tripAction[0]} →</button>}</div>
    {offers.length > 0 && <div className={`driver-offer-list${offers.length > 1 ? ' has-many' : ''}`}>
      {offers.map((offerItem) => {
        const expired = expiredOfferIds.has(offerItem.trip.id) || isOfferExpired(offerItem.offer.expiresAt);
        return <article className="driver-offer-item" key={offerItem.trip.id}>
          <OfferExpiryCard
            offer={offerItem.offer}
            origin={offerItem.trip.origin?.address}
            destination={offerItem.trip.destination?.address}
            passengerName={offerItem.trip.passengerName}
            estimatedAmount={offerItem.trip.estimatedAmount}
            currency={offerItem.trip.currency}
            onExpired={(value) => onOfferExpired(offerItem.trip.id, value)}
            compact={offers.length > 1}
          />
          <div className="location-buttons driver-offer-actions">
            <button className="button button-primary" type="button" disabled={busy || expired} onClick={() => onAcceptOffer(offerItem)}>{busy ? 'Procesando…' : 'Aceptar'}</button>
            <button className="button button-ghost" type="button" disabled={busy || expired} onClick={() => onRejectOffer(offerItem)}>Rechazar</button>
          </div>
        </article>;
      })}
    </div>}
    {driverTrip ? <div className="driver-current-trip">
      <TripCard
        trip={driverTrip}
        className="driver-trip-card"
        liveLocation={liveLocation}
        routeStart={driverTrip.status === 'IN_PROGRESS' ? driverTrip.origin : liveLocation || driverTrip.location}
        routeEnd={driverTrip.status === 'IN_PROGRESS' ? driverTrip.destination : driverTrip.origin}
        routeLegKey={`${driverTrip.id}:${driverTrip.status === 'IN_PROGRESS' ? 'ride' : 'pickup'}`}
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
        <span>{sharing ? locationMode === 'gps' ? 'Compartiendo GPS en tiempo real.' : `Simulando a ${demoSpeedKmh} km/h.` : 'Compartí GPS real o simulá el recorrido.'}</span>
        <div className="location-buttons">
          {(!sharing || locationMode === 'demo') && <label className="simulation-speed">Velocidad
            <select value={demoSpeedKmh} onChange={(event) => onDemoSpeedChange(Number(event.target.value))} aria-label="Velocidad de simulación">
              <option value="20">20 km/h</option>
              <option value="40">40 km/h</option>
              <option value="60">60 km/h</option>
              <option value="80">80 km/h</option>
              <option value="100">100 km/h</option>
            </select>
          </label>}
          <button className="button button-ghost small-button" type="button" onClick={onToggleDemoLocation}>{sharing && locationMode === 'demo' ? 'Detener simulación' : 'Simular recorrido'}</button>
          <button className="button button-ghost small-button" type="button" onClick={onStartGps}>{sharing && locationMode === 'gps' ? 'Detener GPS' : 'Usar GPS'}</button>
        </div>
      </div>}
    </div> : !offers.length && <div className="empty-state compact-empty"><div><span className="empty-icon">↗</span><strong>{offerStatusTitle}</strong><p>{offerStatusMessage}</p></div></div>}
  </section>;
}
