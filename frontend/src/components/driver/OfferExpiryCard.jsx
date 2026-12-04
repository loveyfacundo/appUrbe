import { useEffect, useRef, useState } from 'react';
import { money } from '../../utils/trips.js';

export default function OfferExpiryCard({
  offer,
  origin,
  destination,
  passengerName,
  estimatedAmount,
  currency,
  onExpired,
  compact = false
}) {
  const [now, setNow] = useState(Date.now);
  const [totalMs, setTotalMs] = useState(Math.max(1000, Number(offer.ttlSeconds) * 1000 || 1000));
  const expiryNotifiedRef = useRef(false);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  useEffect(() => {
    expiryNotifiedRef.current = false;
    onExpiredRef.current?.(false);
    const expiresAt = Date.parse(offer.expiresAt);
    const updateCountdown = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (!expiryNotifiedRef.current && (!Number.isFinite(expiresAt) || currentTime >= expiresAt)) {
        expiryNotifiedRef.current = true;
        onExpiredRef.current?.(true);
      }
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 250);
    return () => clearInterval(timer);
  }, [offer.expiresAt]);

  useEffect(() => {
    setTotalMs(Math.max(1000, Number(offer.ttlSeconds) * 1000 || 1000));
  }, [offer.expiresAt]);

  const expiresAt = Date.parse(offer.expiresAt);
  const remainingMs = Number.isFinite(expiresAt) ? Math.max(0, expiresAt - now) : 0;
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const progress = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
  const urgent = remainingMs > 0 && remainingMs <= 5000;
  const countdown = `${String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:${String(remainingSeconds % 60).padStart(2, '0')}`;

  return <article className={`offer-expiry-card${urgent ? ' is-urgent' : ''}${compact ? ' is-compact' : ''}`}>
    <div className="offer-expiry-heading">
      <div className="offer-expiry-route">
        <strong>Nueva oferta de viaje</strong>
        <span>{origin} → {destination}</span>
      </div>
      <span className="offer-expiry-countdown" aria-live="polite">
        {remainingMs > 0 ? `Vence en ${countdown}` : 'Oferta vencida'}
      </span>
    </div>
    <div
      className="offer-countdown-track"
      role="progressbar"
      aria-label="Tiempo restante para aceptar la oferta"
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={Math.round(progress)}
    >
      <div className="offer-countdown-fill" style={{ width: `${progress}%` }} />
    </div>
    <div className="offer-expiry-fare">
      <span>Tarifa estimada para el pasajero</span>
      <strong>{estimatedAmount == null ? 'No disponible' : money(estimatedAmount, currency)}</strong>
    </div>
    {passengerName && <p className="offer-expiry-hint">Pasajero: <strong>{passengerName}</strong></p>}
    {!compact && <p className="offer-expiry-hint">El importe final se calcula al terminar con las métricas GPS; si no hay mediciones, se usa la ruta estimada.</p>}
    {!compact && <p className="offer-expiry-hint">
      {remainingMs > 0 ? 'Respondé antes de que finalice el tiempo.' : 'Actualizando ofertas disponibles…'}
    </p>}
  </article>;
}

export function isOfferExpired(expiresAt) {
  const timestamp = Date.parse(expiresAt);
  return !Number.isFinite(timestamp) || timestamp <= Date.now();
}
