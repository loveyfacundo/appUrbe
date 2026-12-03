import { useCallback, useEffect, useRef, useState } from 'react';
import DriverAccountSection from '../../components/driver/DriverAccountSection.jsx';
import DriverAvailabilityBanner from '../../components/driver/DriverAvailabilityBanner.jsx';
import DriverOfferNotification from '../../components/driver/DriverOfferNotification.jsx';
import DriverTripSection from '../../components/driver/DriverTripSection.jsx';
import CancellationPanel from '../../components/trips/CancellationPanel.jsx';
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
  const [sharing, setSharing] = useState(false);
  const [locationMode, setLocationMode] = useState('');
  const [offer, setOffer] = useState(null);
  const [offerExpired, setOfferExpired] = useState(false);
  const watchId = useRef(null);
  const availabilityCoordinates = useRef(null);
  const availabilityLocationRequestId = useRef(0);
  const locationStartedForTrip = useRef(null);
  const tripMetricsRef = useRef(null);
  const demoProgressRef = useRef({ tripId: null, progress: 0 });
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
      notify(message, 'error');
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
        setSharingAvailabilityLocation(true);
        notify('Compartiendo tu ubicación para recibir ofertas cercanas.');
      } catch (error) {
        if (requestId === availabilityLocationRequestId.current) {
          setAvailabilityLocationError(error.message);
          notify(error.message, 'error');
        }
      } finally {
        if (requestId === availabilityLocationRequestId.current) setAvailabilityLocationBusy(false);
      }
    }, (error) => {
      if (requestId !== availabilityLocationRequestId.current) return;
      setAvailabilityLocationBusy(false);
      const message = error.message || 'No se pudo acceder al GPS.';
      setAvailabilityLocationError(message);
      notify(message, 'error');
    }, { enableHighAccuracy: true, timeout: 10000 });
  }, [availabilityLocationBusy, sharingAvailabilityLocation, session, notify]);

  useEffect(() => {
    if (!sharing || !activeTripId) return undefined;
    if (locationMode === 'gps') {
      if (!navigator.geolocation) {
        setSharing(false);
        setLocationMode('');
        notify('Este navegador no ofrece geolocalización.', 'error');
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
            notify(error.message, 'error');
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
        if (activeTripStatus === 'IN_PROGRESS') {
          accumulateTripLocation(tripMetricsRef.current, activeTripId, coords);
        }
        publishLocation(latestCoordinates);
      }, (error) => {
        active = false;
        setSharing(false);
        setLocationMode('');
        notify(error.message || 'Se perdió la señal GPS.', 'error');
      }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 10000 });
      const timer = setInterval(() => publishLocation(latestCoordinates), 3000);
      return () => {
        active = false;
        clearInterval(timer);
        if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
        watchId.current = null;
      };
    }
    const origin = { latitude: activeTripOriginLatitude, longitude: activeTripOriginLongitude };
    const destination = { latitude: activeTripDestinationLatitude, longitude: activeTripDestinationLongitude };
    if (activeTripOriginLatitude == null || activeTripOriginLongitude == null ||
        activeTripDestinationLatitude == null || activeTripDestinationLongitude == null) {
      setSharing(false);
      setLocationMode('');
      notify('El viaje no contiene coordenadas para simular la ubicación.', 'error');
      return undefined;
    }
    const controller = new AbortController();
    let active = true;
    let sending = false;
    let timer;
    const startSimulation = async () => {
      const geometry = await fetchRoadGeometry(origin, destination, { signal: controller.signal });
      const segments = buildRouteSegments(geometry.coordinates);
      if (!segments.length) throw new Error('No se encontró una ruta vial para simular');
      if (!active) return;
      if (demoProgressRef.current.tripId !== activeTripId) {
        demoProgressRef.current = { tripId: activeTripId, progress: 0 };
      }

      const publishPoint = async () => {
        if (!active || sending) return;
        sending = true;
        try {
          const point = pointAtRouteProgress(segments, demoProgressRef.current.progress);
          await sendDriverLocation(session, { ...point, accuracyMeters: 8 });
          demoProgressRef.current.progress = demoProgressRef.current.progress >= 1
            ? 0
            : Math.min(1, demoProgressRef.current.progress + .05);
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
      timer = setInterval(publishPoint, 3000);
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
      notify('Este navegador no ofrece geolocalización.', 'error');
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
          notify(error.message, 'error');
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
      publishLocation();
    }, (error) => {
      if (!active) return;
      failed = true;
      availabilityCoordinates.current = null;
      setSharingAvailabilityLocation(false);
      const message = error.message || 'Se perdió la señal GPS.';
      setAvailabilityLocationError(message);
      notify(message, 'error');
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
    if (availabilityBusy) return;
    const available = !status.available;
    if (!available) {
      availabilityLocationRequestId.current += 1;
      availabilityCoordinates.current = null;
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
      notify(available
        ? 'Disponibilidad activada. Iniciando el envío de tu ubicación GPS.'
        : 'Dejaste de estar disponible.');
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
    demoProgressRef.current = { tripId: activeTripId, progress: 0 };
    notify('Simulación iniciada sobre la ruta vial del viaje.');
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
      try {
        await sendDriverLocation(session, coords);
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
    if (!offer || driverTrip) return null;
    return <DriverOfferNotification
      offer={offer}
      busy={busy}
      offerExpired={offerExpired}
      onExpired={setOfferExpired}
      onAccept={() => answerOffer(true)}
      onReject={() => answerOffer(false)}
    />;
  }
  return <>
    {driverStatus && <DriverAvailabilityBanner
      status={status}
      hasActiveTrip={hasActiveTrip}
      availabilityLocationBusy={availabilityLocationBusy}
      availabilityLocationError={availabilityLocationError}
      sharingAvailabilityLocation={sharingAvailabilityLocation}
    />}
    <div className="two-column">
      <DriverAccountSection
        status={status}
        session={session}
        availabilityBusy={availabilityBusy}
        availabilityLocationBusy={availabilityLocationBusy}
        availabilityLocationAttempted={availabilityLocationAttempted}
        availabilityLocationError={availabilityLocationError}
        sharingAvailabilityLocation={sharingAvailabilityLocation}
        hasActiveTrip={hasActiveTrip}
        onRetryGps={startAvailabilityLocation}
        onToggleAvailability={toggleAvailability}
        onCreateProfile={createProfile}
        onAddVehicle={addVehicle}
      />
    <DriverTripSection
      driverTrip={driverTrip}
      offer={offer}
      busy={busy}
      offerExpired={offerExpired}
      onOfferExpired={setOfferExpired}
      onAcceptOffer={() => answerOffer(true)}
      onRejectOffer={() => answerOffer(false)}
      onAdvance={advance}
      sharing={sharing}
      locationMode={locationMode}
      onToggleDemoLocation={toggleDemoLocation}
      onStartGps={startGps}
      offerStatusTitle={offerStatusTitle}
      offerStatusMessage={offerStatusMessage}
      session={session}
      notify={notify}
      cancellationPolicy={cancellationPolicy}
      cancellationPolicyError={cancellationPolicyError}
      onTripCancelled={onTripCancelled}
      />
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
