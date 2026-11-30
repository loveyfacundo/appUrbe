import { useEffect, useRef, useState } from 'react';
import { TRIP_STEPS, dateLabel, statusLabel, statusTone } from '../../utils/trips.js';

export function LocationField({ type, label, point, onChange, onSearchSelect }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const debounceRef = useRef(null);

  async function searchAddress(text) {
    if (!text || text.trim().length < 3) {
      setResults([]);
      return;
    }
    setSearching(true);
    try {
      // Búsqueda con Nominatim OpenStreetMap priorizando Resistencia, Chaco
      const viewbox = '-59.08,-27.40,-58.90,-27.50'; // Coordenadas aproximadas de Resistencia
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(text + ', Resistencia, Chaco')}&viewbox=${viewbox}&bounded=0&limit=5`);
      const data = await res.json();
      setResults(data);
    } catch {
      setResults([]);
    } finally {
      setSearching(false);
    }
  }

  function handleAddressInput(event) {
    const text = event.target.value;
    onChange('address', text);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      searchAddress(text);
    }, 400);
  }

  function selectResult(item) {
    onChange('address', item.display_name.split(',')[0] + ', Resistencia');
    onChange('latitude', parseFloat(item.lat));
    onChange('longitude', parseFloat(item.lon));
    setResults([]);
  }

  return <div className="location-field" style={{ position: 'relative' }}>
    <div className="location-indicator"><span className={`location-dot${type === 'destination' ? ' destination' : ''}`} />{type === 'origin' && <span className="location-connector" />}</div>
    <label className="field" style={{ width: '100%' }}><span>{label}</span>
      <input 
        value={point.address} 
        minLength="3" 
        maxLength="200" 
        required 
        placeholder="Ej: French 414, Av. Sarmiento 2200..." 
        onChange={handleAddressInput} 
      />
      {results.length > 0 && (
        <ul className="address-dropdown" style={{
          position: 'absolute', top: '70px', left: 0, right: 0, zIndex: 1000,
          background: '#1a2332', border: '1px solid #2a3b50', borderRadius: '6px',
          listStyle: 'none', padding: '4px 0', margin: 0, boxShadow: '0 8px 16px rgba(0,0,0,0.4)'
        }}>
          {results.map((r) => (
            <li 
              key={r.place_id} 
              onClick={() => selectResult(r)}
              style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '13px', borderBottom: '1px solid #2a3b50' }}
              onMouseEnter={(e) => e.target.style.background = '#253549'}
              onMouseLeave={(e) => e.target.style.background = 'transparent'}
            >
              📍 {r.display_name}
            </li>
          ))}
        </ul>
      )}
      <span className="coordinate-row">
        <input aria-label={`Latitud de ${label.toLowerCase()}`} type="number" step="any" min="-90" max="90" value={point.latitude} required onChange={(event) => onChange('latitude', event.target.value)} />
        <input aria-label={`Longitud de ${label.toLowerCase()}`} type="number" step="any" min="-180" max="180" value={point.longitude} required onChange={(event) => onChange('longitude', event.target.value)} />
      </span>
    </label>
  </div>;
}

export function TripCard({ trip }) {
  return <article className="card trip-card">
    <div className="map-top"><div><h2 className="card-title">Mapa en tiempo real (Resistencia, Chaco)</h2><p className="card-subtitle">{trip ? trip.driverId ? 'Siguiendo el viaje con OpenStreetMap.' : 'Esperando asignación de chofer.' : 'Mapa satelital y vial activo.'}</p></div><span className={`status-badge${trip ? ` status-${statusTone(trip.status)}` : ''}`}>{trip ? statusLabel(trip.status) : 'Sin viaje activo'}</span></div>
    <div className="map-canvas" style={{ minHeight: '320px', position: 'relative' }}>
      <RealLeafletMap trip={trip} />
    </div>
    {trip && <div className="map-legend"><span className="legend-item"><i className="legend-swatch" />Origen</span><span className="legend-item"><i className="legend-swatch legend-swatch-end" />Destino</span>{trip.driverId && <span className="legend-item"><i className="legend-swatch legend-swatch-driver" />Chofer</span>}</div>}
    {trip ? <div className="trip-summary">
      <div className="trip-summary-top"><code className="trip-id">{trip.id}</code><span className="trip-time">{dateLabel(trip.updatedAt)}</span></div>
      <div className="timeline" aria-label="Progreso del viaje">{TRIP_STEPS.map(([status, label], index) => {
        const progress = TRIP_STEPS.findIndex(([value]) => value === trip.status);
        const failed = ['NO_DRIVERS_AVAILABLE', 'CANCELLED', 'CANCELLED_BY_PASSENGER', 'CANCELLED_BY_DRIVER'].includes(trip.status);
        const done = !failed && progress >= index && progress >= 0;
        return <div key={status} className={`timeline-step${done ? ' is-done' : ''}${progress === index && !failed ? ' is-current' : ''}`}><span className="timeline-point" /><span>{label}</span></div>;
      })}</div>
      <div className="trip-summary-top"><span className="card-subtitle">{trip.origin?.address} → {trip.destination?.address}</span><CopyButton value={trip.id} notify={() => {}} /></div>
    </div> : <div className="empty-state"><div><span className="empty-icon">↗</span><strong>Tu próximo viaje empieza acá</strong><p>Elegí origen y destino en Resistencia para calcular la tarifa.</p></div></div>}
  </article>;
}

function RealLeafletMap({ trip }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);

  useEffect(() => {
    if (!mapContainerRef.current || !window.L) return;

    if (!mapInstanceRef.current) {
      // Centrar en Plaza 25 de Mayo, Resistencia por defecto
      const map = window.L.map(mapContainerRef.current).setView([-27.4514, -58.9866], 14);
      window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(map);
      mapInstanceRef.current = map;
    }

    const map = mapInstanceRef.current;
    markersRef.current.forEach(m => m.remove());
    markersRef.current = [];

    if (trip && trip.origin && trip.destination) {
      const origLat = Number(trip.origin.latitude);
      const origLon = Number(trip.origin.longitude);
      const destLat = Number(trip.destination.latitude);
      const destLon = Number(trip.destination.longitude);

      if (Number.isFinite(origLat) && Number.isFinite(origLon)) {
        const mOrig = window.L.marker([origLat, origLon], {
          title: 'Origen: ' + (trip.origin.address || '')
        }).addTo(map).bindPopup(`<b>Origen:</b> ${trip.origin.address || ''}`).openPopup();
        markersRef.current.push(mOrig);
      }

      if (Number.isFinite(destLat) && Number.isFinite(destLon)) {
        const mDest = window.L.marker([destLat, destLon], {
          title: 'Destino: ' + (trip.destination.address || '')
        }).addTo(map).bindPopup(`<b>Destino:</b> ${trip.destination.address || ''}`);
        markersRef.current.push(mDest);
      }

      // Dibujar línea de trayecto
      const routeLine = window.L.polyline([[origLat, origLon], [destLat, destLon]], {
        color: '#3b82f6', weight: 4, opacity: 0.8, dashArray: '8, 8'
      }).addTo(map);
      markersRef.current.push(routeLine);

      // Si hay ubicación en vivo del chofer
      if (trip.location && Number.isFinite(Number(trip.location.latitude))) {
        const driverLat = Number(trip.location.latitude);
        const driverLon = Number(trip.location.longitude);
        const driverMarker = window.L.circleMarker([driverLat, driverLon], {
          radius: 9, color: '#10b981', fillColor: '#10b981', fillOpacity: 1
        }).addTo(map).bindPopup('<b>Chofer en movimiento</b>');
        markersRef.current.push(driverMarker);
      }

      const bounds = window.L.latLngBounds([[origLat, origLon], [destLat, destLon]]);
      map.fitBounds(bounds, { padding: [40, 40] });
    }
  }, [trip]);

  return <div ref={mapContainerRef} style={{ width: '100%', height: '320px', borderRadius: '8px' }} />;
}

export function Guidance({ trip }) {
  if (!trip) return <div className="empty-state compact-empty"><div><strong>Seguimiento en tiempo real</strong><p>Al crear un viaje, el estado y la posición se actualizarán aquí.</p></div></div>;
  return <>
    <Detail label="Estado actual">{statusLabel(trip.status)}</Detail>
    <Detail label="Chofer asignado">{trip.driverId ? `${trip.driverId.slice(0, 8)}…` : 'Pendiente'}</Detail>
    <Detail label="Última ubicación">{trip.location ? `${Number(trip.location.latitude).toFixed(4)}, ${Number(trip.location.longitude).toFixed(4)}` : 'Aún no disponible'}</Detail>
    <Detail label="Actualizado">{dateLabel(trip.updatedAt)}</Detail>
    {trip.status === 'NO_DRIVERS_AVAILABLE' && <div className="banner"><span>!</span><div><strong>No encontramos un chofer</strong>Podés volver a intentar cuando haya conductores disponibles.</div></div>}
  </>;
}

export function Detail({ label, children }) {
  return <div className="detail-row"><span>{label}</span><strong>{children}</strong></div>;
}

export function CopyButton({ value, notify }) {
  return <button className="inline-action" type="button" onClick={async () => {
    try {
      await navigator.clipboard.writeText(value);
      notify('ID del viaje copiado.');
    } catch {
      notify(value);
    }
  }}>Copiar ID</button>;
}
