import { useCallback, useEffect, useRef, useState } from 'react';
import DriverAccountSection from '../../components/driver/DriverAccountSection.jsx';
import DriverAvailabilityBanner from '../../components/driver/DriverAvailabilityBanner.jsx';
import DriverOfferNotification from '../../components/driver/DriverOfferNotification.jsx';
import DriverTripSection from '../../components/driver/DriverTripSection.jsx';
import CancellationPanel from '../../components/trips/CancellationPanel.jsx';
import TripMap from '../../components/trips/TripMap.jsx';
import { request } from '../../services/api.js';
import {
  accumulateTripLocation,
  buildRouteSegments,
  getTripMeasurements,
  pointAtRouteProgress
} from '../../utils/driver-location.js';
import { fetchRoadGeometry } from '../../utils/routing.js';
import { statusLabel } from '../../utils/trips.js';

export default function DriverPage({
  session,
  notify,
  notifyAvailability,
  resetAvailabilityNotices,
  driverStatus,
  setDriverStatus,
  driverTrip,
  setDriverTrip,
  loadDriverStatus,
  cancellationPolicy,
  cancellationPolicyError,
  onTripCancelled,
  isHome = true
}) {
  const [busy, setBusy] = useState(false);
  const [availabilityBusy, setAvailabilityBusy] = useState(false);
  const [availabilityLocationBusy, setAvailabilityLocationBusy] = useState(false);
  const [availabilityLocationAttempted, setAvailabilityLocationAttempted] = useState(false);
  const [availabilityLocationError, setAvailabilityLocationError] = useState('');
  const [sharingAvailabilityLocation, setSharingAvailabilityLocation] = useState(false);
  const [availabilityPosition, setAvailabilityPosition] = useState(null);
  const [sharing, setSharing] = useState(false);
  const [locationMode, setLocationMode] = useState('');
  const [demoSpeedKmh, setDemoSpeedKmh] = useState(40);
  const [offers, setOffers] = useState([]);
  const [expiredOfferIds, setExpiredOfferIds] = useState(() => new Set());
  const watchId = useRef(null);
  const availabilityCoordinates = useRef(null);
  const availabilityLocationRequestId = useRef(0);
  const locationStartedForTrip = useRef(null);
  const tripMetricsRef = useRef(null);
  const demoProgressRef = useRef({ tripId: null, leg: null, progress: 0 });
  const demoSpeedRef = useRef(demoSpeedKmh);
  demoSpeedRef.current = demoSpeedKmh;
  const pollError = useRef(null);
  const activeTripId = driverTrip?.id;
  const activeTripStatus = driverTrip?.status;
  const activeTripOriginLatitude = driverTrip?.origin?.latitude;
  const activeTripOriginLongitude = driverTrip?.origin?.longitude;
  const activeTripDestinationLatitude = driverTrip?.destination?.latitude;
  const activeTripDestinationLongitude = driverTrip?.destination?.longitude;
  const hasActiveTrip = Boolean(driverTrip && ['ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS'].includes(driverTrip.status));

  useEffect(() => () => {
    availabilityLocationRequestId.current += 1;
  }, []);

  const startAvailabilityLocation = useCallback(() => {
    if (availabilityLocationBusy || sharingAvailabilityLocation) return;
    setAvailabilityLocationAttempted(true);
    setAvailabilityLocationError('');
    if (!navigator.geolocation) {
      const message = 'Este navegador no ofrece geolocalización.';
      setAvailabilityLocationError(message);
      (notifyAvailability || notify)(message, 'error');
      return;
    }

    const requestId = availabilityLocationRequestId.current + 1;
    availabilityLocationRequestId.current = requestId;
    setAvailabilityLocationBusy(true);
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      if (requestId !== availabilityLocationRequestId.current) return;
      const coordinates = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracy
      };
      try {
        await sendDriverLocation(session, coordinates);
        if (requestId !== availabilityLocationRequestId.current) return;
        availabilityCoordinates.current = coordinates;
        setAvailabilityPosition(coordinates);
        setSharingAvailabilityLocation(true);
      } catch (error) {
        if (requestId === availabilityLocationRequestId.current) {
          setAvailabilityLocationError(error.message);
          (notifyAvailability || notify)(error.message, 'error');
        }
      } finally {
        if (requestId === availabilityLocationRequestId.current) setAvailabilityLocationBusy(false);
      }
    }, (error) => {
      if (requestId !== availabilityLocationRequestId.current) return;
      setAvailabilityLocationBusy(false);
      const message = error.message || 'No se pudo acceder al GPS.';
      setAvailabilityLocationError(message);
      (notifyAvailability || notify)(message, 'error');
    }, { enableHighAccuracy: true, timeout: 10000 });
  }, [availabilityLocationBusy, sharingAvailabilityLocation, session, notify]);

  useEffect(() => {
    if (!sharing || !activeTripId) return undefined;
    if (locationMode === 'gps') {
      if (!navigator.geolocation) {
        setSharing(false);
        setLocationMode('');
        (notifyAvailability || notify)('Este navegador no ofrece geolocalización.', 'error');
        return undefined;
      }
      let active = true;
      let sending = false;
      let latestCoordinates = null;
      const publishLocation = async (coordinates) => {
        if (!active || sending || !coordinates) return;
        sending = true;
        try {
          await sendDriverLocation(session, coordinates);
        } catch (error) {
          if (active) {
            setSharing(false);
            setLocationMode('');
            (notifyAvailability || notify)(error.message, 'error');
          }
        } finally {
          sending = false;
        }
      };
      watchId.current = navigator.geolocation.watchPosition(({ coords }) => {
        latestCoordinates = {
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracyMeters: coords.accuracy
        };
        setAvailabilityPosition(latestCoordinates);
        if (activeTripStatus === 'IN_PROGRESS') {
          accumulateTripLocation(tripMetricsRef.current, activeTripId, coords);
        }
        publishLocation(latestCoordinates);
      }, (error) => {
        active = false;
        setSharing(false);
        setLocationMode('');
        (notifyAvailability || notify)(error.message || 'Se perdió la señal GPS.', 'error');
      }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 });
      const timer = setInterval(() => publishLocation(latestCoordinates), 3000);
      return () => {
        active = false;
        clearInterval(timer);
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      };
    }
    const simulationLeg = activeTripStatus === 'IN_PROGRESS' ? 'ride' : 'pickup';
    const origin = simulationLeg === 'ride'
      ? { latitude: activeTripOriginLatitude, longitude: activeTripOriginLongitude }
      : availabilityPosition;
    const destination = simulationLeg === 'ride'
      ? { latitude: activeTripDestinationLatitude, longitude: activeTripDestinationLongitude }
      : { latitude: activeTripOriginLatitude, longitude: activeTripOriginLongitude };
    if (origin?.latitude == null || origin?.longitude == null ||
        destination?.latitude == null || destination?.longitude == null) {
      setSharing(false);
      setLocationMode('');
      notify(simulationLeg === 'pickup'
        ? 'Necesitás una ubicación GPS para simular el recorrido hasta el pasajero.'
        : 'El viaje no contiene coordenadas para simular la ubicación.', 'error');
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    let sending = false;
    let timer;
    let lastProgressAt = null;
    const startSimulation = async () => {
      const geometry = await fetchRoadGeometry(origin, destination, { signal: controller.signal });
      const segments = buildRouteSegments(geometry.coordinates);
      if (!segments.length) throw new Error('No se encontró una ruta vial para simular');
      const routeDistanceKm = segments[segments.length - 1].endDistanceKm;
      if (!active) return;
      if (demoProgressRef.current.tripId !== activeTripId || demoProgressRef.current.leg !== simulationLeg) {
        demoProgressRef.current = { tripId: activeTripId, leg: simulationLeg, progress: 0 };
      }

      const publishPoint = async () => {
        if (!active || sending) return;
        sending = true;
        try {
          const point = pointAtRouteProgress(segments, demoProgressRef.current.progress);
          await sendDriverLocation(session, { ...point, accuracyMeters: 8 });
          setAvailabilityPosition({ ...point, accuracyMeters: 8 });
          const now = Date.now();
          if (demoProgressRef.current.progress >= 1) {
            setSharing(false);
            setLocationMode('');
            notify('La simulación llegó al destino.');
          } else if (lastProgressAt !== null) {
            const elapsedHours = (now - lastProgressAt) / 3_600_000;
            demoProgressRef.current.progress = Math.min(1,
              demoProgressRef.current.progress + (demoSpeedRef.current * elapsedHours / routeDistanceKm));
          }
          lastProgressAt = now;
        } catch (error) {
          if (active) {
            setSharing(false);
            setLocationMode('');
            notify(error.message, 'error');
          }
        } finally {
          sending = false;
        }
      };

      publishPoint();
      timer = setInterval(publishPoint, 2000);
    };
    startSimulation().catch((error) => {
      if (!active || error.name === 'AbortError') return;
      setSharing(false);
      setLocationMode('');
      notify(`No se pudo simular el recorrido: ${error.message}`, 'error');
    });
    return () => {
      active = false;
      if (timer) clearInterval(timer);
      controller.abort();
    };
  }, [
    sharing,
    locationMode,
    activeTripId,
    activeTripStatus,
    activeTripOriginLatitude,
    activeTripOriginLongitude,
    activeTripDestinationLatitude,
    activeTripDestinationLongitude,
    session.accessToken,
    session.user.id,
    notify
  ]);

  useEffect(() => {
    if (!sharingAvailabilityLocation || driverStatus?.available !== true || driverTrip) return undefined;
    if (!navigator.geolocation) {
      setSharingAvailabilityLocation(false);
      availabilityCoordinates.current = null;
      setAvailabilityLocationError('Este navegador no ofrece geolocalización.');
      (notifyAvailability || notify)('Este navegador no ofrece geolocalización.', 'error');
      return undefined;
    }

    let active = true;
    let sending = false;
    let failed = false;
    const publishLocation = async () => {
      const coordinates = availabilityCoordinates.current;
      if (!active || failed || sending || !coordinates) return;
      sending = true;
      try {
        await sendDriverLocation(session, coordinates);
      } catch (error) {
        if (active) {
          failed = true;
          availabilityCoordinates.current = null;
          setSharingAvailabilityLocation(false);
          setAvailabilityLocationError(error.message);
          (notifyAvailability || notify)(error.message, 'error');
        }
      } finally {
        sending = false;
      }
    };
    const watchId = navigator.geolocation.watchPosition(({ coords }) => {
      availabilityCoordinates.current = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracy
      };
      setAvailabilityPosition(availabilityCoordinates.current);
      publishLocation();
    }, (error) => {
      if (!active) return;
      failed = true;
      availabilityCoordinates.current = null;
      setSharingAvailabilityLocation(false);
      const message = error.message || 'Se perdió la señal GPS.';
      setAvailabilityLocationError(message);
      (notifyAvailability || notify)(message, 'error');
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 });
    const timer = setInterval(publishLocation, 3000);
    return () => {
      active = false;
      clearInterval(timer);
      navigator.geolocation.clearWatch(watchId);
    };
  }, [sharingAvailabilityLocation, driverStatus?.available, Boolean(driverTrip), session.accessToken, session.user.id, notify]);

  useEffect(() => {
    if (driverStatus?.available !== true || hasActiveTrip || sharingAvailabilityLocation ||
        availabilityLocationBusy || availabilityLocationAttempted) return;
    startAvailabilityLocation();
  }, [
    driverStatus?.available,
    hasActiveTrip,
    sharingAvailabilityLocation,
    availabilityLocationBusy,
    availabilityLocationAttempted,
    startAvailabilityLocation
  ]);

  useEffect(() => {
    if (!driverTrip) {
      setLocationMode('');
      setSharing(false);
      tripMetricsRef.current = null;
      setAvailabilityLocationAttempted(false);
      setAvailabilityLocationError('');
      return;
    }
    if (driverTrip && ['COMPLETED', 'CANCELLED', 'CANCELLED_BY_DRIVER', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_OPERATOR'].includes(driverTrip.status)) {
      setLocationMode('');
      setSharing(false);
      availabilityCoordinates.current = null;
      setSharingAvailabilityLocation(false);
      tripMetricsRef.current = null;
      setAvailabilityLocationAttempted(false);
      setAvailabilityLocationError('');
      return;
    }
    if (!driverTrip || locationStartedForTrip.current === driverTrip.id) return;
    availabilityCoordinates.current = null;
    setSharingAvailabilityLocation(false);
    setAvailabilityLocationAttempted(false);
    setAvailabilityLocationError('');
    locationStartedForTrip.current = driverTrip.id;
    setLocationMode('gps');
    setSharing(true);
  }, [driverTrip]);

  useEffect(() => {
    if (driverTrip && ['ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS'].includes(driverTrip.status)) return undefined;
    let active = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const current = await request('/api/v1/viajes/ofertas/actual', { token: session.accessToken });
        if (!active) return;
        pollError.current = null;
        if (current.trip && ['ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS'].includes(current.trip.status)) {
          setDriverTrip(current.trip);
          setOffers([]);
        } else {
          setDriverTrip(null);
          const currentOffers = Array.isArray(current.offers)
            ? current.offers
            : current.offer && current.trip ? [{ offer: current.offer, trip: current.trip }] : [];
          setOffers(currentOffers);
          setExpiredOfferIds((previous) => new Set([...previous].filter((id) => currentOffers.some((item) => item.trip.id === id))));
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
  const offerStatusTitle = availabilityLocationBusy
    ? 'Buscando ubicación'
    : status.available && !sharingAvailabilityLocation
      ? 'Ubicación necesaria'
      : 'Esperando ofertas';
  const offerStatusMessage = availabilityLocationBusy
    ? 'Obteniendo tu posición GPS para buscar viajes cercanos.'
    : status.available && availabilityLocationError
      ? `${availabilityLocationError} Revisá el permiso de ubicación y reintentá.`
      : status.available && !sharingAvailabilityLocation
        ? 'El GPS se activará automáticamente mientras estés disponible.'
        : status.available
          ? 'Tu disponibilidad y ubicación están activas; las ofertas aparecerán acá.'
          : 'Activá tu disponibilidad para recibir solicitudes automáticamente.';
  const answerOffer = async (accept, offerItem) => {
    const tripId = offerItem?.trip?.id;
    if (!tripId) return;
    setBusy(true);
    try {
      const result = await request(`/api/v1/viajes/${encodeURIComponent(tripId)}/oferta`, {
        method: 'POST', token: session.accessToken, body: { accept }
      });
      setOffers((current) => current.filter((item) => item.trip.id !== tripId));
      setExpiredOfferIds((current) => new Set([...current].filter((id) => id !== tripId)));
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

  const markOfferExpired = (tripId, expired) => {
    setExpiredOfferIds((current) => {
      const next = new Set(current);
      if (expired) next.add(tripId);
      else next.delete(tripId);
      return next;
    });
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
    if (availabilityBusy) return;
    const available = !status.available;
    if (!available) {
      availabilityLocationRequestId.current += 1;
      availabilityCoordinates.current = null;
      setAvailabilityPosition(null);
      setSharingAvailabilityLocation(false);
      setAvailabilityLocationAttempted(false);
      setAvailabilityLocationError('');
      setAvailabilityLocationBusy(false);
    } else {
      setAvailabilityLocationAttempted(false);
      setAvailabilityLocationError('');
    }
    setAvailabilityBusy(true);
    try {
      const result = await request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/disponibilidad`, {
        method: 'PATCH', token: session.accessToken, body: { available }
      });
      setDriverStatus((current) => ({
        ...current,
        enabled: result.habilitado,
        available: result.disponible
      }));
      resetAvailabilityNotices?.();
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setAvailabilityBusy(false);
    }
  };

  const advance = async () => {
    const next = ({
      ASSIGNED: 'DRIVER_ARRIVING',
      DRIVER_ARRIVING: 'DRIVER_ARRIVED',
      DRIVER_ARRIVED: 'IN_PROGRESS',
      IN_PROGRESS: 'COMPLETED'
    })[driverTrip?.status];
    if (!next) return;
    const measurements = next === 'COMPLETED'
      ? getTripMeasurements(tripMetricsRef.current, driverTrip.id)
      : null;
    try {
      const result = await request(`/api/v1/viajes/${encodeURIComponent(driverTrip.id)}/estado`, {
        method: 'PATCH', token: session.accessToken,
        body: { status: next, ...(measurements || {}) }
      });
      if (next === 'IN_PROGRESS') {
        tripMetricsRef.current = {
          tripId: driverTrip.id,
          startedAt: Date.now(),
          distanceKm: 0,
          lastPosition: null
        };
      }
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
    if (sharing && locationMode === 'demo') {
      setSharing(false);
      setLocationMode('');
      notify('Se detuvo la simulación del recorrido.');
      return;
    }
    setLocationMode('demo');
    setSharing(true);
    const leg = activeTripStatus === 'IN_PROGRESS' ? 'ride' : 'pickup';
    demoProgressRef.current = { tripId: activeTripId, leg, progress: 0 };
    notify(leg === 'pickup' ? 'Simulación iniciada hacia el punto de recogida.' : 'Simulación iniciada sobre la ruta del viaje.');
  };

  const startGps = () => {
    if (!navigator.geolocation) {
      notify('Este navegador no ofrece geolocalización.', 'error');
      return;
    }
    if (sharing && locationMode === 'gps') {
      setSharing(false);
      setLocationMode('');
      return;
    }
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      const location = {
        latitude: coords.latitude,
        longitude: coords.longitude,
        accuracyMeters: coords.accuracy
      };
      try {
        await sendDriverLocation(session, location);
        setAvailabilityPosition(location);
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

  if (!isHome) {
    if (!offers.length || driverTrip) return null;
    return <DriverOfferNotification
      offer={offers[0]}
      busy={busy}
      offerExpired={expiredOfferIds.has(offers[0].trip.id)}
      onExpired={(expired) => markOfferExpired(offers[0].trip.id, expired)}
      onAccept={() => answerOffer(true, offers[0])}
      onReject={() => answerOffer(false, offers[0])}
    />;
  }
  const availabilitySummary = availabilityBusy
    ? 'Actualizando…'
    : hasActiveTrip
      ? 'En viaje activo'
      : availabilityLocationBusy
        ? 'Obteniendo GPS…'
        : status.available
          ? sharingAvailabilityLocation
            ? 'Compartiendo ubicación'
            : availabilityLocationError
              ? 'GPS sin permiso'
              : 'Esperando ubicación'
          : 'Desactivada';

  const tripSection = <DriverTripSection
    driverTrip={driverTrip}
    offers={offers}
    busy={busy}
    expiredOfferIds={expiredOfferIds}
    onOfferExpired={markOfferExpired}
    onAcceptOffer={(offerItem) => answerOffer(true, offerItem)}
    onRejectOffer={(offerItem) => answerOffer(false, offerItem)}
    onAdvance={advance}
    sharing={sharing}
    locationMode={locationMode}
    onToggleDemoLocation={toggleDemoLocation}
    onStartGps={startGps}
    offerStatusTitle={offerStatusTitle}
    offerStatusMessage={offerStatusMessage}
    demoSpeedKmh={demoSpeedKmh}
    onDemoSpeedChange={setDemoSpeedKmh}
    session={session}
    notify={notify}
    cancellationPolicy={cancellationPolicy}
    cancellationPolicyError={cancellationPolicyError}
    onTripCancelled={onTripCancelled}
    liveLocation={availabilityPosition}
  />;

  return <>
    <div className="page-heading">
      <div>
        <div className="eyebrow">ESPACIO DEL CHOFER</div>
        <h1>Tu próxima oportunidad.</h1>
        <p>Prepará tu cuenta y recibí ofertas de viaje automáticamente.</p>
      </div>
      {status.enabled === true && <div className="driver-availability-header">
        <div className="driver-availability-copy">
          <strong>Disponibilidad</strong>
          <span>{availabilitySummary}</span>
        </div>
        <div className="availability-controls">
          {status.available && !hasActiveTrip && availabilityLocationAttempted && !sharingAvailabilityLocation && !availabilityLocationBusy && (
            <button className="button button-ghost small-button" type="button" disabled={availabilityBusy} onClick={startAvailabilityLocation}>
              Reintentar GPS
            </button>
          )}
          <button
            className={`switch${status.available ? ' is-on' : ''}`}
            type="button"
            role="switch"
            aria-label="Disponibilidad"
            aria-checked={Boolean(status.available)}
            disabled={availabilityBusy || hasActiveTrip}
            onClick={toggleAvailability}
          />
        </div>
      </div>}
    </div>
    {driverStatus && <DriverAvailabilityBanner
      status={status}
      hasActiveTrip={hasActiveTrip}
      availabilityLocationBusy={availabilityLocationBusy}
      availabilityLocationError={availabilityLocationError}
      sharingAvailabilityLocation={sharingAvailabilityLocation}
      notify={notifyAvailability || notify}
    />}
    <div className="driver-home-stack">
      {driverStatus && status.enabled !== true && <DriverAccountSection
        status={status}
        session={session}
        onCreateProfile={createProfile}
        onAddVehicle={addVehicle}
      />}
      {status.enabled === true && !driverTrip ? (
        <div className="driver-map-stage">
          <section className="card driver-availability-map">
            <div className="map-top">
              <div>
                <h2 className="card-title">Tu ubicación en tiempo real</h2>
                <p className="card-subtitle">
                  {status.available ? 'Se actualiza mientras estás disponible.' : 'Activá tu disponibilidad para compartir tu ubicación GPS.'}
                </p>
              </div>
              <span className="status-badge">{status.available ? 'GPS' : 'En pausa'}</span>
            </div>
            <div className="map-canvas">
              <TripMap trip={null} liveLocation={status.available ? availabilityPosition : null} />
            </div>
          </section>
          <div className="driver-offer-overlay">{tripSection}</div>
        </div>
      ) : (
        tripSection
      )}
    </div>
  </>;
}

function sendDriverLocation(session, coordinates) {
  return request(`/api/v1/conductores/${encodeURIComponent(session.user.id)}/ubicacion`, {
    method: 'POST',
    token: session.accessToken,
    body: {
      latitude: coordinates.latitude,
      longitude: coordinates.longitude,
      accuracyMeters: coordinates.accuracyMeters ?? coordinates.accuracy
    }
  });
}
