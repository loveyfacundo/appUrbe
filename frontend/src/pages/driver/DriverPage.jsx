import { useEffect, useRef, useState } from 'react';
import Field from '../../components/Field.jsx';
import { Detail, TripCard } from '../../components/trips/TripComponents.jsx';
import { request } from '../../services/api.js';
import { money, statusLabel } from '../../utils/trips.js';

export default function DriverPage({ session, notify, driverStatus, setDriverStatus, driverTrip, setDriverTrip, loadDriverStatus }) {
  const [busy, setBusy] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [locationMode, setLocationMode] = useState('');
  const [offer, setOffer] = useState(null);
  const [offerExpired, setOfferExpired] = useState(false);
  const watchId = useRef(null);
  const locationStartedForTrip = useRef(null);
  const pollError = useRef(null);

  useEffect(() => {
    if (!sharing || !driverTrip) return undefined;
    if (locationMode === 'gps') {
      if (!navigator.geolocation) {
        setSharing(false);
        setLocationMode('');
        notify('Este navegador no ofrece geolocalización.', 'error');
        return undefined;
      }
      watchId.current = navigator.geolocation.watchPosition(async ({ coords }) => {
        try {
          await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/ubicacion`, {
            method: 'POST', token: session.accessToken,
            body: { latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy }
          });
        } catch (error) {
          setSharing(false);
          setLocationMode('');
          notify(error.message, 'error');
        }
      }, (error) => {
        setSharing(false);
        setLocationMode('');
        notify(error.message || 'Se perdió la señal GPS.', 'error');
      }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 });
      return () => {
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      };
    }
    let progress = 0;
    const origin = driverTrip.origin;
    const destination = driverTrip.destination;
    if (!origin || !destination) {
      setSharing(false);
      setLocationMode('');
      notify('El viaje no contiene coordenadas para simular la ubicación.', 'error');
      return undefined;
    }
    const sendPoint = async () => {
      const latitude = origin.latitude + (destination.latitude - origin.latitude) * progress;
      const longitude = origin.longitude + (destination.longitude - origin.longitude) * progress;
      try {
        await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/ubicacion`, {
          method: 'POST', token: session.accessToken, body: { latitude, longitude, accuracyMeters: 8 }
        });
        progress = progress >= 1 ? 0 : progress + .08;
      } catch (error) {
        setSharing(false);
        setLocationMode('');
        notify(error.message, 'error');
      }
    };
    sendPoint();
    const timer = setInterval(sendPoint, 3000);
    return () => clearInterval(timer);
  }, [sharing, locationMode, driverTrip, session.accessToken, session.user.id, notify]);

  useEffect(() => {
    if (!driverTrip) {
      setLocationMode('');
      setSharing(false);
      return;
    }
    if (driverTrip && ['COMPLETED', 'CANCELLED', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_OPERATOR'].includes(driverTrip.status)) {
      setLocationMode('');
      setSharing(false);
      return;
    }
    if (!driverTrip || locationStartedForTrip.current === driverTrip.id) return;
    locationStartedForTrip.current = driverTrip.id;
    setLocationMode('gps');
    setSharing(true);
  }, [driverTrip]);

  useEffect(() => {
    if (driverTrip && ['ASSIGNED', 'DRIVER_ARRIVING', 'IN_PROGRESS'].includes(driverTrip.status)) return undefined;
    let active = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const current = await request('/api/v1/viajes/ofertas/actual', { token: session.accessToken });
        if (!active) return;
        pollError.current = null;
        if (current.trip && ['ASSIGNED', 'DRIVER_ARRIVING', 'IN_PROGRESS'].includes(current.trip.status)) {
          setDriverTrip(current.trip);
          setOffer(null);
        } else {
          setDriverTrip(null);
          setOffer(current.offer ? current : null);
        }
      } catch (error) {
        if (active && pollError.current !== error.message) {
          pollError.current = error.message;
          notify(error.message, 'error');
        }
      } finally {
        loading = false;
      }
    };
    refresh();
    const timer = setInterval(refresh, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [driverTrip, session.accessToken, setDriverTrip, notify]);

  const status = driverStatus || {};
  const answerOffer = async (accept) => {
    if (!offer?.trip?.id) return;
    setBusy(true);
    try {
      const result = await request(`/api/v1/viajes/${encodeURIComponent(offer.trip.id)}/oferta`, {
        method: 'POST', token: session.accessToken, body: { accept }
      });
      setOffer(null);
      if (accept && result.trip) {
        setDriverTrip(result.trip);
        notify('¡Oferta aceptada! El viaje ya está vinculado a tu cuenta.');
      } else {
        notify('Oferta rechazada.');
      }
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const createProfile = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await request('/api/v1/conductores/perfil', { method: 'POST', token: session.accessToken, body: data });
      notify('Perfil de chofer creado.');
      await loadDriverStatus();
    } catch (error) {
      notify(error.message, 'error');
    }
  };

  const addVehicle = async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await request('/api/v1/conductores/vehiculos', {
        method: 'POST', token: session.accessToken,
        body: { plate: data.plate, brand: data.brand, model: data.model, year: Number(data.year), capacity: 4 }
      });
      notify('Vehículo registrado.');
      await loadDriverStatus();
    } catch (error) {
      notify(error.message, 'error');
    }
  };

  const toggleAvailability = async () => {
    const available = !status.available;
    try {
      const result = await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/disponibilidad`, {
        method: 'PATCH', token: session.accessToken, body: { available }
      });
      setDriverStatus(result);
      notify(available ? 'Ahora figurás como disponible.' : 'Dejaste de estar disponible.');
    } catch (error) {
      notify(error.message, 'error');
    }
  };

  const advance = async () => {
    const next = ({ ASSIGNED: 'DRIVER_ARRIVING', DRIVER_ARRIVING: 'IN_PROGRESS', IN_PROGRESS: 'COMPLETED' })[driverTrip?.status];
    if (!next) return;
    try {
      const result = await request(`/api/v1/viajes/${encodeURIComponent(driverTrip.id)}/estado`, {
        method: 'PATCH', token: session.accessToken,
        body: { status: next, ...(next === 'COMPLETED' ? { distanceKm: 5.2, durationMinutes: 18 } : {}) }
      });
      setDriverTrip(result);
      if (next === 'COMPLETED') {
        setSharing(false);
        setLocationMode('');
      }
      notify(next === 'COMPLETED' ? 'Viaje finalizado.' : `Estado actualizado: ${statusLabel(next)}.`);
    } catch (error) {
      notify(error.message, 'error');
    }
  };

  const toggleDemoLocation = () => {
    if (sharing) {
      setSharing(false);
      setLocationMode('');
      notify('Se detuvo el envío de ubicación.');
      return;
    }
    setLocationMode('demo');
    setSharing(true);
    notify('Simulación iniciada: el pasajero verá moverse el marcador.');
  };

  const startGps = () => {
    if (!navigator.geolocation) {
      notify('Este navegador no ofrece geolocalización.', 'error');
      return;
    }
    if (sharing) {
      setSharing(false);
      setLocationMode('');
      return;
    }
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      try {
        await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/ubicacion`, {
          method: 'POST', token: session.accessToken,
          body: { latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy }
        });
        setLocationMode('gps');
        setSharing(true);
        notify('Compartiendo ubicación GPS.');
      } catch (error) {
        notify(error.message, 'error');
      }
    }, (error) => notify(error.message || 'No se pudo acceder al GPS.', 'error'), {
      enableHighAccuracy: true, timeout: 10000
    });
  };

  const enabled = status.enabled === true;
  const ready = Boolean(status.vehicleRegistered);
  return <>
    <div className={`banner${enabled && status.available ? ' banner-success' : ''}`}><span>{enabled && status.available ? '✓' : '!'}</span><div><strong>{enabled && status.available ? 'Estás disponible para viajar' : 'Completá la configuración de chofer'}</strong>{enabled && status.available ? 'Te avisaremos cuando haya una oferta de viaje para aceptar.' : 'Necesitás completar tu perfil, registrar el vehículo y que un administrador habilite la cuenta.'}</div></div>
    <div className="two-column">
      <section className="card card-pad">
        <div className="card-header"><div><span className="step-label">TU CUENTA</span><h2 className="card-title" style={{ marginTop: 7 }}>Preparación del chofer</h2><p className="card-subtitle">Un paso por cada requisito.</p></div></div>
        <div className="checklist">
          <CheckRow done={status.profileExists === true} label="Perfil de chofer" />
          <CheckRow done={ready} label="Vehículo registrado" />
          <CheckRow done={enabled} label="Habilitación administrativa" />
        </div>
        {status.profileExists === false && <form className="form-grid" onSubmit={createProfile}>
          <Field label="Número de licencia"><input name="licenseNumber" required placeholder="LIC-000000" /></Field>
          <Field label="Vencimiento de licencia"><input name="licenseExpiresAt" type="date" required /></Field>
          <button className="button button-primary field-full" type="submit">Crear perfil</button>
        </form>}
        {status.profileExists && !ready && <form className="form-grid" onSubmit={addVehicle}>
          <Field label="Patente"><input name="plate" required placeholder="AB 123 CD" /></Field>
          <Field label="Marca"><input name="brand" required placeholder="Toyota" /></Field>
          <Field label="Modelo"><input name="model" required placeholder="Etios" /></Field>
          <Field label="Año"><input name="year" type="number" min="1950" max="2200" defaultValue="2022" required /></Field>
          <button className="button button-primary field-full" type="submit">Registrar vehículo</button>
        </form>}
        {enabled && <div className="switch-row"><div className="switch-copy"><strong>Disponibilidad</strong><span>{driverTrip && !['COMPLETED', 'CANCELLED', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_OPERATOR'].includes(driverTrip.status) ? 'Estás realizando un viaje; tu disponibilidad no se puede cambiar.' : status.available ? 'Aceptás solicitudes de viaje.' : 'Activá tu disponibilidad para recibir viajes.'}</span></div><button className={`switch${status.available ? ' is-on' : ''}`} type="button" role="switch" aria-checked={Boolean(status.available)} disabled={Boolean(driverTrip && !['COMPLETED', 'CANCELLED', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_OPERATOR'].includes(driverTrip.status))} onClick={toggleAvailability} /></div>}
        {!enabled && ready && <div className="banner"><span>i</span><div>Pedile al administrador que habilite tu perfil con tu ID: <strong>{session.user.id}</strong></div></div>}
        <button className="text-button" type="button" onClick={loadDriverStatus}>Actualizar estado de la cuenta</button>
      </section>
      <section className="card card-pad">
        <div className="card-header"><div><span className="step-label">OFERTAS Y VIAJE</span><h2 className="card-title" style={{ marginTop: 7 }}>{driverTrip ? 'Tu viaje actual' : 'Ofertas disponibles'}</h2><p className="card-subtitle">{driverTrip ? 'El punto de recogida y tu ubicación en vivo.' : 'Las ofertas dirigidas a vos aparecerán acá.'}</p></div></div>
        {offer && <div className="driver-current-trip">
          <OfferExpiryCard offer={offer.offer} origin={offer.trip.origin?.address} destination={offer.trip.destination?.address} passengerName={offer.trip.passengerName} estimatedAmount={offer.trip.estimatedAmount} currency={offer.trip.currency} onExpired={setOfferExpired} />
          <div className="location-buttons">
            <button className="button button-primary" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={() => answerOffer(true)}>{busy ? 'Procesando…' : 'Aceptar oferta'}</button>
            <button className="button button-ghost" type="button" disabled={busy || offerExpired || isOfferExpired(offer.offer.expiresAt)} onClick={() => answerOffer(false)}>Rechazar</button>
          </div>
        </div>}
        {driverTrip ? <div className="driver-current-trip">
          <div className="banner banner-success"><span>✓</span><div><strong>{statusLabel(driverTrip.status)}</strong>{driverTrip.origin?.address} → {driverTrip.destination?.address}</div></div>
          <TripCard trip={driverTrip} />
          {({ ASSIGNED: ['Ya estoy en camino', 'DRIVER_ARRIVING'], DRIVER_ARRIVING: ['Iniciar viaje', 'IN_PROGRESS'], IN_PROGRESS: ['Finalizar viaje', 'COMPLETED'] })[driverTrip.status] && <button className="button button-primary" type="button" onClick={advance}>{({ ASSIGNED: 'Ya estoy en camino', DRIVER_ARRIVING: 'Iniciar viaje', IN_PROGRESS: 'Finalizar viaje' })[driverTrip.status]} →</button>}
          {driverTrip.status !== 'COMPLETED' && <div className="location-actions">
            <span>{sharing ? locationMode === 'gps' ? 'Compartiendo GPS en tiempo real.' : 'Posición simulada cada 3 segundos.' : 'Compartí GPS real o simulá el recorrido.'}</span>
            <div className="location-buttons">
              <button className="button button-ghost small-button" type="button" onClick={toggleDemoLocation}>{sharing ? 'Detener' : 'Simular'}</button>
              <button className="button button-ghost small-button" type="button" onClick={startGps}>{sharing && locationMode === 'gps' ? 'Detener GPS' : 'Usar GPS'}</button>
            </div>
          </div>}
        </div> : !offer && <div className="empty-state"><div><span className="empty-icon">↗</span><strong>Esperando ofertas</strong><p>Activá tu disponibilidad para recibir solicitudes automáticamente.</p></div></div>}
      </section>
    </div>
  </>;
}

function OfferExpiryCard({ offer, origin, destination, passengerName, estimatedAmount, currency, onExpired }) {
  const [now, setNow] = useState(Date.now);
  const [totalMs, setTotalMs] = useState(Math.max(1000, Number(offer.ttlSeconds) * 1000 || 1000));
  const expiryNotifiedRef = useRef(false);

  useEffect(() => {
    expiryNotifiedRef.current = false;
    onExpired(false);
    const expiresAt = Date.parse(offer.expiresAt);
    const updateCountdown = () => {
      const currentTime = Date.now();
      setNow(currentTime);
      if (!expiryNotifiedRef.current && (!Number.isFinite(expiresAt) || currentTime >= expiresAt)) {
        expiryNotifiedRef.current = true;
        onExpired(true);
      }
    };
    updateCountdown();
    const timer = setInterval(updateCountdown, 250);
    return () => clearInterval(timer);
  }, [offer.expiresAt, onExpired]);

  useEffect(() => {
    setTotalMs(Math.max(1000, Number(offer.ttlSeconds) * 1000 || 1000));
  }, [offer.expiresAt]);

  const expiresAt = Date.parse(offer.expiresAt);
  const remainingMs = Number.isFinite(expiresAt) ? Math.max(0, expiresAt - now) : 0;
  const remainingSeconds = Math.ceil(remainingMs / 1000);
  const progress = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
  const urgent = remainingMs > 0 && remainingMs <= 5000;
  const countdown = `${String(Math.floor(remainingSeconds / 60)).padStart(2, '0')}:${String(remainingSeconds % 60).padStart(2, '0')}`;

  return <article className={`offer-expiry-card${urgent ? ' is-urgent' : ''}`}>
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
    <p className="offer-expiry-hint">El importe final se calcula al terminar el viaje.</p>
    <p className="offer-expiry-hint">
      {remainingMs > 0 ? 'Respondé antes de que finalice el tiempo.' : 'Actualizando ofertas disponibles…'}
    </p>
  </article>;
}

function isOfferExpired(expiresAt) {
  const timestamp = Date.parse(expiresAt);
  return !Number.isFinite(timestamp) || timestamp <= Date.now();
}

function CheckRow({ done, label }) {
  return <div className={`check-row${done ? ' is-complete' : ''}`}><span className="check-mark">{done ? '✓' : '·'}</span>{label} {done ? 'completo' : 'pendiente'}</div>;
}
