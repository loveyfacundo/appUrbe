import OfferExpiryCard, { isOfferExpired } from './OfferExpiryCard.jsx';

export default function DriverOfferNotification({
  offer,
  busy,
  offerExpired,
  onExpired,
  onAccept,
  onReject
}) {
  return <aside className="offer-notification" aria-label="Nueva oferta de viaje" aria-live="polite">
    <OfferExpiryCard offer={offer.offer} origin={offer.trip.origin?.address} destination={offer.trip.destination?.address} passengerName={offer.trip.passengerName} estimatedAmount={offer.trip.estimatedAmount} currency={offer.trip.currency} onExpired={onExpired} />
    <div className="location-buttons">
      <button className="button button-primary" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={onAccept}>{busy ? 'Procesando…' : 'Aceptar oferta'}</button>
      <button className="button button-ghost" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={onReject}>Rechazar</button>
    </div>
  </aside>;
}
