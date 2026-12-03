import { useState } from 'react';
import { Guidance, LocationField, RoutePreview, TripCard } from '../../components/trips/TripComponents.jsx';
import CancellationPanel from '../../components/trips/CancellationPanel.jsx';
import { request } from '../../services/api.js';
import { dateLabel, EMPTY_LOCATION, hasValidLocation, RESISTENCIA_PRESETS, money } from '../../utils/trips.js';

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
  const [origin, setOrigin] = useState({ ...RESISTENCIA_PRESETS[1] }); // UTN FRRe por defecto
  const [destination, setDestination] = useState({ ...RESISTENCIA_PRESETS[0] }); // Plaza 25 de Mayo por defecto
  const [presetTarget, setPresetTarget] = useState('destination');
  const [busy, setBusy] = useState(false);
  const [resolvingPickup, setResolvingPickup] = useState(false);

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
    if (!quote || resolvingPickup) return;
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
    <div className="content-grid">
      <section className="card card-pad">
        <div className="card-header"><div><span className="step-label">PASO 01 · NUEVO VIAJE</span><h2 className="card-title" style={{ marginTop: 7 }}>Elegí tu recorrido</h2><p className="card-subtitle">La tarifa se estima en el servidor.</p></div><span className="status-badge">Auto</span></div>
        <form onSubmit={getQuote}>
          <div className="location-fields">
            <LocationField type="origin" label="Punto de partida" point={origin} disabled={resolvingPickup} onChange={(key, value) => updatePoint(setOrigin, key, value)} />
            <LocationField type="destination" label="¿A dónde vamos?" point={destination} disabled={resolvingPickup} onChange={(key, value) => updatePoint(setDestination, key, value)} />
          </div>
          <div className="frequent-places">
            <span className="frequent-places-label">Lugares frecuentes de Resistencia:</span>
            <div className="place-target-row" role="group" aria-label="Aplicar lugar frecuente a">
              <span>Usar como:</span>
              <button className={`place-target${presetTarget === 'origin' ? ' is-active' : ''}`} type="button" aria-pressed={presetTarget === 'origin'} onClick={() => setPresetTarget('origin')}>Punto de partida</button>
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
          <button className="inline-action location-action" type="button" disabled={resolvingPickup} onClick={useLocation}>{resolvingPickup ? 'Buscando dirección del punto…' : '◎ Usar mi ubicación actual como punto de recogida'}</button>
          <p className="card-subtitle">Compartimos con el chofer solo el punto de recogida que indiques, no tu ubicación en vivo.</p>
          {quote && <><div className="fare-box"><span>Estimación del viaje</span><strong className="fare-amount">{money(quote.amount, quote.currency)}</strong></div><p className="fare-footnote">Ruta vial: {quote.distanceKm.toLocaleString('es-AR', { maximumFractionDigits: 1 })} km · {Math.ceil(quote.estimatedMinutes)} min aprox. Válida hasta {dateLabel(quote.expiresAt)}; no contempla tráfico en vivo. El monto final puede variar según el recorrido medido.</p></>}
          <button className="button button-primary button-wide" type="submit" disabled={busy || resolvingPickup || !hasValidLocation(origin) || !hasValidLocation(destination)}><span>{busy ? 'Calculando…' : quote ? 'Actualizar estimación' : 'Calcular estimación'}</span><span>↗</span></button>
          {quote && <button className="button button-secondary button-wide" type="button" disabled={busy} onClick={createTrip}>Confirmar y solicitar viaje <span>→</span></button>}
        </form>
      </section>
      <div>
        {trip
          ? <TripCard trip={trip} />
          : quote
            ? <RoutePreview origin={quote.origin} destination={quote.destination} routeGeometry={quote.routeGeometry} />
            : <TripCard trip={null} />}
        {trip && <CancellationPanel
          session={session}
          trip={trip}
          policy={cancellationPolicy}
          policyError={cancellationPolicyError}
          notify={notify}
          onCancelled={onTripCancelled}
        />}
        <section className="card card-pad guidance-card"><div className="card-header"><div><span className="step-label">SEGUIMIENTO</span><h2 className="card-title" style={{ marginTop: 7 }}>El viaje, paso a paso</h2></div></div><Guidance trip={trip} /></section>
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
