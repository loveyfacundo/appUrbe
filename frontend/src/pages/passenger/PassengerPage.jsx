import { useEffect, useRef, useState } from 'react';
import { LocationField, RoutePreview, TripCard } from '../../components/trips/TripComponents.jsx';
import CancellationPanel from '../../components/trips/CancellationPanel.jsx';
import { request } from '../../services/api.js';
import { dateLabel, hasValidLocation, RESISTENCIA_PRESETS, money } from '../../utils/trips.js';

export default function PassengerPage({
  session,
  notify,
  trip,
  setActiveTrip,
  quote,
  setQuote,
  cancellationPolicy,
  cancellationPolicyError,
  onTripCancelled
}) {
  const [origin, setOrigin] = useState({ address: '', latitude: '', longitude: '' });
  const [destination, setDestination] = useState({ address: '', latitude: '', longitude: '' });
  const [presetTarget, setPresetTarget] = useState('destination');
  const [busy, setBusy] = useState(false);
  const [resolvingPickup, setResolvingPickup] = useState(false);
  const [quoteExpired, setQuoteExpired] = useState(false);
  const [quoteSecondsLeft, setQuoteSecondsLeft] = useState(0);
  const notifiedExpiredQuote = useRef(null);

  useEffect(() => {
    if (!quote?.expiresAt) {
      setQuoteExpired(false);
      setQuoteSecondsLeft(0);
      return undefined;
    }
    const updateExpiry = () => {
      const remainingSeconds = Math.max(0, Math.ceil((Date.parse(quote.expiresAt) - Date.now()) / 1000));
      setQuoteSecondsLeft(remainingSeconds);
      if (remainingSeconds === 0 && notifiedExpiredQuote.current !== quote.quoteId) {
        notifiedExpiredQuote.current = quote.quoteId;
        setQuoteExpired(true);
        notify('La cotización venció. Volvé a calcular el precio antes de solicitar el viaje.', 'error');
      }
    };
    updateExpiry();
    const timer = setInterval(updateExpiry, 1000);
    return () => clearInterval(timer);
  }, [quote, notify]);

  function updatePoint(setPoint, key, value) {
    setPoint((current) => ({
      ...current,
      [key]: value,
      ...(key === 'address' ? { latitude: '', longitude: '' } : {})
    }));
    setQuote(null);
  }

  async function getQuote(event) {
    event.preventDefault();
    if (resolvingPickup) return;
    if (!hasValidLocation(origin) || !hasValidLocation(destination)) {
      notify('Elegí una sugerencia para el punto de partida y el destino.', 'error');
      return;
    }
    setBusy(true);
    try {
      const cleanOrigin = {
        address: origin.address,
        latitude: Number(origin.latitude),
        longitude: Number(origin.longitude)
      };
      const cleanDestination = {
        address: destination.address,
        latitude: Number(destination.latitude),
        longitude: Number(destination.longitude)
      };

      const estimate = await request('/api/v1/tarifas/estimacion', {
        method: 'POST',
        token: session.accessToken,
        body: {
          origin: cleanOrigin,
          destination: cleanDestination
        }
      });
      setQuote({
        ...estimate,
        origin: cleanOrigin,
        destination: cleanDestination
      });
      notify('Estimación calculada correctamente.');
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function createTrip() {
    if (!quote || quoteExpired || resolvingPickup) return;
    setBusy(true);
    try {
      const cleanOrigin = {
        address: quote.origin.address,
        latitude: Number(quote.origin.latitude),
        longitude: Number(quote.origin.longitude)
      };
      const cleanDestination = {
        address: quote.destination.address,
        latitude: Number(quote.destination.latitude),
        longitude: Number(quote.destination.longitude)
      };

      const result = await request('/api/v1/viajes', {
        method: 'POST', token: session.accessToken,
        body: { origin: cleanOrigin, destination: cleanDestination, scheduledAt: null, quoteId: quote.quoteId }
      });
      setActiveTrip(result);
      setQuote(null);
      notify('Viaje solicitado. Estamos buscando un chofer disponible.');
    } catch (error) {
      if (error.message?.toLocaleLowerCase('es-AR').includes('cotización') && error.message?.toLocaleLowerCase('es-AR').includes('venció')) {
        setQuoteExpired(true);
        notify('La cotización venció. Volvé a calcular el precio antes de solicitar el viaje.', 'error');
        return;
      }
      notify(error.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  function useLocation() {
    if (!navigator.geolocation) return notify('Este navegador no ofrece geolocalización.', 'error');
    setResolvingPickup(true);
    setQuote(null);
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      const { latitude, longitude } = coords;
      let address;
      try {
        const parameters = new URLSearchParams({
          format: 'jsonv2',
          lat: String(latitude),
          lon: String(longitude),
          zoom: '18',
          addressdetails: '1'
        });
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?${parameters}`);
        if (!response.ok) throw new Error(`La búsqueda de dirección falló (HTTP ${response.status})`);
        const result = await response.json();
        address = formatPickupAddress(result);
        if (!address) throw new Error('No se encontró una dirección para este punto');
      } catch (error) {
        address = `Punto de recogida: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
        notify(`${error.message}. Se compartirán las coordenadas del punto de recogida.`, 'error');
      } finally {
        setResolvingPickup(false);
      }
      setOrigin((current) => ({ ...current, address, latitude, longitude }));
      if (!address.startsWith('Punto de recogida:')) {
        notify('El punto de recogida se actualizó con una dirección.');
      }
    }, (error) => {
      setResolvingPickup(false);
      notify(error.message || 'No se pudo obtener tu ubicación.', 'error');
    }, { enableHighAccuracy: true, timeout: 10000 });
  }

  return <>
    <div className="content-grid passenger-trip-layout">
      {trip ? <div className="passenger-active-info">
        <TripCard trip={trip} showMap={false} />
        <CancellationPanel
          session={session}
          trip={trip}
          policy={cancellationPolicy}
          policyError={cancellationPolicyError}
          notify={notify}
          onCancelled={onTripCancelled}
        />
      </div> : <section className="card card-pad">
        <div className="card-header"><div><span className="step-label">PASO 1 · NUEVO VIAJE</span><h2 className="card-title" style={{ marginTop: 7 }}>Definí el origen y el destino</h2><p className="card-subtitle">Buscá ambos lugares para ver el precio estimado del viaje.</p></div></div>
        <form onSubmit={getQuote}>
          <div className="location-fields">
            <LocationField type="origin" label="Origen · ¿dónde te buscamos?" point={origin} disabled={resolvingPickup} onChange={(key, value) => updatePoint(setOrigin, key, value)} />
            <LocationField type="destination" label="Destino · ¿a dónde viajás?" point={destination} disabled={resolvingPickup} onChange={(key, value) => updatePoint(setDestination, key, value)} />
          </div>
          <div className="frequent-places">
            <span className="frequent-places-label">Elegí un lugar frecuente de Resistencia:</span>
            <div className="place-target-row" role="group" aria-label="Aplicar lugar frecuente a">
              <span>Agregarlo como:</span>
              <button className={`place-target${presetTarget === 'origin' ? ' is-active' : ''}`} type="button" aria-pressed={presetTarget === 'origin'} onClick={() => setPresetTarget('origin')}>Origen</button>
              <button className={`place-target${presetTarget === 'destination' ? ' is-active' : ''}`} type="button" aria-pressed={presetTarget === 'destination'} onClick={() => setPresetTarget('destination')}>Destino</button>
            </div>
            <div className="place-presets">
              {RESISTENCIA_PRESETS.map((p) => (
                <button
                  key={p.label}
                  className="place-preset"
                  type="button"
                  title={`Usar ${p.label} como ${presetTarget === 'origin' ? 'punto de partida' : 'destino'}`}
                  onClick={() => {
                    (presetTarget === 'origin' ? setOrigin : setDestination)({ ...p });
                    setQuote(null);
                  }}
                >
                  📍 {p.label}
                </button>
              ))}
            </div>
          </div>
          <button className="inline-action location-action" type="button" disabled={resolvingPickup} onClick={useLocation}>{resolvingPickup ? 'Obteniendo tu ubicación…' : '◎ Usar mi ubicación actual como origen'}</button>
          <p className="card-subtitle">Tu ubicación actual solo se usa para completar el origen; no compartimos tu posición en vivo durante el viaje.</p>
          {quote && <><div className="fare-box"><span>{quoteExpired ? 'Cotización vencida' : 'Precio estimado'}</span><strong className="fare-amount">{money(quote.amount, quote.currency)}</strong></div><p className={`fare-footnote${quoteExpired ? ' is-expired' : ''}`} role={quoteExpired ? 'alert' : undefined}>{quoteExpired ? 'Para solicitar el viaje, calculá una cotización nueva.' : <>Recorrido estimado: {quote.distanceKm.toLocaleString('es-AR', { maximumFractionDigits: 1 })} km · {Math.ceil(quote.estimatedMinutes)} min. Vence en {Math.floor(quoteSecondsLeft / 60)}:{String(quoteSecondsLeft % 60).padStart(2, '0')}. No incluye demoras por tráfico.</>}</p></>}
          <button className="button button-primary button-wide" type="submit" disabled={busy || resolvingPickup || !hasValidLocation(origin) || !hasValidLocation(destination)}><span>{busy ? 'Calculando precio…' : quote ? quoteExpired ? 'Re-cotizar viaje' : 'Actualizar precio estimado' : 'Calcular precio estimado'}</span><span>↗</span></button>
          {quote && <button className="button button-secondary button-wide" type="button" disabled={busy || quoteExpired} onClick={createTrip}>Solicitar viaje · {money(quote.amount, quote.currency)} <span>→</span></button>}
        </form>
      </section>}
      <div>
        {trip
          ? <TripCard trip={trip} showSummary={false} className="passenger-live-map" />
          : quote
          ? <RoutePreview origin={quote.origin} destination={quote.destination} routeGeometry={quote.routeGeometry} />
            : <TripCard trip={null} />}
      </div>
    </div>
  </>;
}

function formatPickupAddress(result) {
  const address = result.address || {};
  const street = [
    address.road || address.pedestrian || address.footway || address.path,
    address.house_number
  ].filter(Boolean).join(' ');
  const city = address.city || address.town || address.village || address.municipality;
  const parts = [...new Set([
    street,
    address.neighbourhood || address.suburb || address.quarter,
    city,
    address.state
  ].filter(Boolean))];
  const formatted = parts.length
    ? parts.join(', ')
    : result.display_name?.split(',').slice(0, 3).map((part) => part.trim()).join(', ');
  return formatted?.slice(0, 200) || '';
}
