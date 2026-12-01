import { useEffect, useRef, useState } from 'react';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, setWorkerUrl } from 'maplibre-gl';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { TRIP_STEPS, dateLabel, hasValidLocation, statusLabel, statusTone } from '../../utils/trips.js';

setWorkerUrl(mapLibreWorkerUrl);

const PLACE_CATEGORIES = [
  {
    label: 'Cafetería',
    include: 'osm.amenity.cafe',
    terms: ['cafeterias', 'cafeteria', 'coffee shops', 'coffee shop', 'cafes', 'cafe']
  },
  {
    label: 'Restaurante',
    include: 'osm.amenity.restaurant',
    terms: ['restaurantes', 'restaurante', 'restaurants', 'restaurant']
  },
  {
    label: 'Bar',
    include: 'osm.amenity.bar,osm.amenity.pub',
    terms: ['bares', 'bar', 'pubs', 'pub']
  },
  {
    label: 'Farmacia',
    include: 'osm.amenity.pharmacy',
    terms: ['farmacias', 'farmacia', 'pharmacies', 'pharmacy']
  },
  {
    label: 'Supermercado',
    include: 'osm.shop.supermarket,osm.shop.convenience',
    terms: ['supermercados', 'supermercado', 'supermarkets', 'supermarket']
  },
  {
    label: 'Panadería',
    include: 'osm.shop.bakery',
    terms: ['panaderias', 'panaderia', 'bakeries', 'bakery']
  },
  {
    label: 'Heladería',
    include: 'osm.amenity.ice_cream',
    terms: ['heladerias', 'heladeria', 'ice cream shops', 'ice cream shop']
  },
  {
    label: 'Universidad',
    include: 'osm.amenity.university',
    terms: ['universidades', 'universidad', 'universities', 'university']
  },
  {
    label: 'Centro de salud',
    include: 'osm.amenity.hospital,osm.amenity.clinic',
    terms: ['hospitales', 'hospital', 'clinicas', 'clinica', 'clinics', 'clinic']
  }
];

const PLACE_CATEGORY_LABELS = {
  'amenity:cafe': 'Cafetería',
  'amenity:restaurant': 'Restaurante',
  'amenity:bar': 'Bar',
  'amenity:pub': 'Pub',
  'amenity:pharmacy': 'Farmacia',
  'amenity:ice_cream': 'Heladería',
  'amenity:university': 'Universidad',
  'amenity:hospital': 'Hospital',
  'amenity:clinic': 'Clínica',
  'amenity:school': 'Escuela',
  'shop:supermarket': 'Supermercado',
  'shop:convenience': 'Almacén',
  'shop:bakery': 'Panadería',
  'shop:pastry': 'Pastelería',
  'shop:butcher': 'Carnicería'
};

export function LocationField({ type, label, point, onChange, disabled = false }) {
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchComplete, setSearchComplete] = useState(false);
  const debounceRef = useRef(null);
  const searchControllerRef = useRef(null);

  useEffect(() => () => {
    clearTimeout(debounceRef.current);
    searchControllerRef.current?.abort();
  }, []);

  async function searchAddress(text) {
    const searchTerm = text.trim();
    if (searchTerm.length < 3) return;

    const search = resolvePlaceSearch(searchTerm);
    const controller = new AbortController();
    searchControllerRef.current = controller;
    try {
      const parameters = new URLSearchParams({
        limit: '10',
        countrycode: 'AR',
        bbox: '-59.08,-27.55,-58.90,-27.40'
      });
      if (search.query) parameters.set('q', search.query);
      if (search.category) parameters.set('include', search.category.include);
      const response = await fetch(`https://photon.komoot.io/api/?${parameters}`, {
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      if (!Array.isArray(data.features)) throw new Error('Respuesta de búsqueda inválida');
      const resultsForSearch = search.isUtnSearch
        ? data.features.filter((item) =>
          item.properties?.osm_key === 'amenity' && item.properties?.osm_value === 'university')
        : data.features;
      setResults(resultsForSearch);
      setSearchComplete(true);
    } catch (error) {
      if (error.name !== 'AbortError') {
        setResults([]);
        setSearchError(`No se pudieron buscar lugares (${error.message}). Intentá nuevamente.`);
        setSearchComplete(true);
      }
    } finally {
      if (searchControllerRef.current === controller) {
        searchControllerRef.current = null;
        setSearching(false);
      }
    }
  }

  function handleAddressInput(event) {
    const text = event.target.value;
    onChange('address', text);
    onChange('latitude', '');
    onChange('longitude', '');
    clearTimeout(debounceRef.current);
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    setResults([]);
    setSearchError('');
    setSearchComplete(false);
    if (text.trim().length < 3) {
      setSearching(false);
      return;
    }
    setSearching(true);
    debounceRef.current = setTimeout(() => {
      searchAddress(text);
    }, 500);
  }

  function selectResult(item) {
    const coordinates = item.geometry?.coordinates;
    const longitude = Array.isArray(coordinates) ? toCoordinate(coordinates[0]) : NaN;
    const latitude = Array.isArray(coordinates) ? toCoordinate(coordinates[1]) : NaN;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      setSearchError('Ese resultado no tiene coordenadas válidas. Elegí otro lugar.');
      return;
    }
    onChange('address', formatPlaceAddress(item.properties || {}));
    onChange('latitude', latitude);
    onChange('longitude', longitude);
    clearTimeout(debounceRef.current);
    searchControllerRef.current?.abort();
    searchControllerRef.current = null;
    setResults([]);
    setSearching(false);
    setSearchError('');
    setSearchComplete(false);
  }

  return <div className="location-field">
    <div className="location-indicator"><span className={`location-dot${type === 'destination' ? ' destination' : ''}`} />{type === 'origin' && <span className="location-connector" />}</div>
    <div className="location-inputs">
      <label className="field" htmlFor={`location-${type}`}><span>{label}</span>
        <input
          id={`location-${type}`}
          value={point.address}
          minLength="3"
          maxLength="200"
          required
          placeholder="Buscá una dirección o lugar"
          onChange={handleAddressInput}
          disabled={disabled}
        />
      </label>
      {!disabled && (searching || searchError || searchComplete) && (
        <div className="address-dropdown" aria-live="polite">
          {searching && <p className="address-search-message" role="status">Buscando lugares…</p>}
          {searchError && <p className="address-search-message address-search-error" role="alert">{searchError}</p>}
          {searchComplete && !searching && !searchError && results.length === 0 && (
            <p className="address-search-message">No encontramos coincidencias en Resistencia. Probá con otro nombre.</p>
          )}
          {results.length > 0 && <>
            <p className="address-search-message" role="status">
              {results.length === 1 ? '1 lugar encontrado.' : `${results.length} lugares encontrados.`} Elegí uno:
            </p>
            <ul role="listbox" aria-label="Lugares sugeridos">
              {results.map((item, index) => {
                const properties = item.properties || {};
                const title = properties.name || properties.street || properties.locality || properties.city || 'Ubicación';
                const category = formatPlaceCategory(properties);
                const address = formatPlaceDetails(properties, title);
                const key = `${properties.osm_type || 'place'}-${properties.osm_id || index}`;
                return <li key={key}>
                  <button className="address-option" type="button" role="option" aria-selected="false" onClick={() => selectResult(item)}>
                    <strong>{category ? `${title} (${category})` : title}</strong>
                    {address && <span>{address}</span>}
                  </button>
                </li>;
              })}
            </ul>
          </>}
        </div>
      )}
      {!disabled && !hasValidLocation(point) && (
        <p className="location-selection-hint">Elegí una sugerencia para ubicar el punto en el mapa.</p>
      )}
    </div>
  </div>;
}

function normalizePlaceSearch(searchTerm) {
  return searchTerm
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es-AR')
    .trim();
}

function resolvePlaceSearch(searchTerm) {
  const normalizedSearch = normalizePlaceSearch(searchTerm);
  const isUtnSearch = /\butn\b/.test(normalizedSearch) ||
    normalizedSearch.includes('universidad tecnologica nacional');
  if (isUtnSearch) {
    return {
      query: normalizedSearch.replace(/\butn\b/g, 'universidad tecnologica nacional'),
      category: null,
      isUtnSearch: true
    };
  }

  for (const category of PLACE_CATEGORIES) {
    for (const term of category.terms) {
      const pattern = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      if (!pattern.test(normalizedSearch)) continue;
      return {
        query: normalizedSearch.replace(pattern, ' ').replace(/\s+/g, ' ').trim(),
        category,
        isUtnSearch: false
      };
    }
  }

  return { query: normalizedSearch, category: null, isUtnSearch: false };
}

function formatPlaceCategory(properties) {
  return PLACE_CATEGORY_LABELS[`${properties.osm_key}:${properties.osm_value}`] || '';
}

function toCoordinate(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) ? coordinate : NaN;
}

function formatPlaceDetails(properties, title) {
  const street = [properties.street, properties.housenumber].filter(Boolean).join(' ');
  return [...new Set([
    street,
    properties.district || properties.locality,
    properties.city || properties.town || properties.village,
    properties.state
  ].filter((part) => part && part !== title))].join(', ');
}

function formatPlaceAddress(properties) {
  const title = properties.name || properties.street || properties.locality || properties.city || 'Ubicación elegida';
  const details = formatPlaceDetails(properties, title) || properties.country;
  return [title, details].filter(Boolean).join(', ').slice(0, 200);
}

export function TripCard({ trip }) {
  return <article className="card trip-card">
    <div className="map-top"><div><h2 className="card-title">Tu recorrido</h2><p className="card-subtitle">{trip ? trip.driverId ? 'Siguiendo el viaje por calles.' : 'Esperando asignación de chofer.' : 'Mapa de calles activo.'}</p></div><span className={`status-badge${trip ? ` status-${statusTone(trip.status)}` : ''}`}>{trip ? statusLabel(trip.status) : 'Sin viaje activo'}</span></div>
    <div className="map-canvas" style={{ minHeight: '320px', position: 'relative' }}>
      <RealMap trip={trip} />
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
      {(trip.passengerName || trip.driverName || trip.vehicle) && <div className="trip-participant-details">
        {trip.passengerName && <Detail label="Pasajero">{trip.passengerName}</Detail>}
        {trip.driverName && <Detail label="Chofer">{trip.driverName}</Detail>}
        {trip.vehicle && <>
          <Detail label="Vehículo">{[trip.vehicle.brand, trip.vehicle.model, trip.vehicle.year].filter(Boolean).join(' ')}</Detail>
          <Detail label="Patente">{trip.vehicle.plate}</Detail>
        </>}
      </div>}
    </div> : <div className="empty-state"><div><span className="empty-icon">↗</span><strong>Tu próximo viaje empieza acá</strong><p>Elegí origen y destino en Resistencia para calcular la tarifa.</p></div></div>}
  </article>;
}

function RealMap({ trip }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);
  const [mapReady, setMapReady] = useState(false);
  const [routeStatus, setRouteStatus] = useState('');

  useEffect(() => {
    if (!mapContainerRef.current) return undefined;

    const map = new MapLibreMap({
      container: mapContainerRef.current,
      style: 'https://tiles.openfreemap.org/styles/positron',
      center: [-58.9866, -27.4514],
      zoom: 14,
      maxZoom: 20,
      attributionControl: true
    });
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    mapInstanceRef.current = map;
    map.once('load', () => {
      map.addSource('driver-position', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] }
      });
      map.addLayer({
        id: 'driver-location-halo',
        type: 'circle',
        source: 'driver-position',
        paint: { 'circle-color': '#235fbd', 'circle-opacity': 0.18, 'circle-radius': 16 }
      });
      map.addLayer({
        id: 'driver-location-dot',
        type: 'circle',
        source: 'driver-position',
        paint: {
          'circle-color': '#173b69',
          'circle-radius': 7,
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 3
        }
      });
      map.on('click', 'driver-location-dot', (event) => {
        new Popup({ offset: 10, closeButton: false })
          .setLngLat(event.lngLat)
          .setText('Chofer en movimiento')
          .addTo(map);
      });
      map.on('mouseenter', 'driver-location-dot', () => {
        map.getCanvas().style.cursor = 'pointer';
      });
      map.on('mouseleave', 'driver-location-dot', () => {
        map.getCanvas().style.cursor = '';
      });
      setMapReady(true);
    });

    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  const originLatitude = toCoordinate(trip?.origin?.latitude);
  const originLongitude = toCoordinate(trip?.origin?.longitude);
  const destinationLatitude = toCoordinate(trip?.destination?.latitude);
  const destinationLongitude = toCoordinate(trip?.destination?.longitude);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !mapReady) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    if (Number.isFinite(originLatitude) && Number.isFinite(originLongitude)) {
      const marker = new Marker({
        element: createMapMarker('pickup'),
        anchor: 'bottom'
      })
        .setLngLat([originLongitude, originLatitude])
        .setPopup(new Popup({ offset: 28, closeButton: false }).setText(`Punto de recogida: ${trip.origin.address || ''}`))
        .addTo(map);
      markersRef.current.push(marker);
    }

    if (Number.isFinite(destinationLatitude) && Number.isFinite(destinationLongitude)) {
      const marker = new Marker({
        element: createMapMarker('destination'),
        anchor: 'bottom'
      })
        .setLngLat([destinationLongitude, destinationLatitude])
        .setPopup(new Popup({ offset: 28, closeButton: false }).setText(`Destino: ${trip.destination.address || ''}`))
        .addTo(map);
      markersRef.current.push(marker);
    }

  }, [
    mapReady,
    trip?.origin?.address,
    originLatitude,
    originLongitude,
    trip?.destination?.address,
    destinationLatitude,
    destinationLongitude
  ]);

  useEffect(() => {
    const source = mapInstanceRef.current?.getSource('driver-position');
    if (!source || !mapReady) return;

    const latitude = toCoordinate(trip?.location?.latitude);
    const longitude = toCoordinate(trip?.location?.longitude);
    const hasLocation = Number.isFinite(latitude) && Number.isFinite(longitude);
    source.setData({
      type: 'FeatureCollection',
      features: hasLocation ? [{
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: [longitude, latitude] }
      }] : []
    });
  }, [mapReady, trip?.location?.latitude, trip?.location?.longitude]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !mapReady) return undefined;

    const sourceId = 'trip-route';
    const casingLayerId = 'trip-route-casing';
    const routeLayerId = 'trip-route-line';
    if (map.getLayer(routeLayerId)) map.removeLayer(routeLayerId);
    if (map.getLayer(casingLayerId)) map.removeLayer(casingLayerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);

    if (!Number.isFinite(originLatitude) || !Number.isFinite(originLongitude) ||
        !Number.isFinite(destinationLatitude) || !Number.isFinite(destinationLongitude)) {
      setRouteStatus('');
      return undefined;
    }

    const controller = new AbortController();
    setRouteStatus('loading');
    const tripBounds = new LngLatBounds();
    tripBounds.extend([originLongitude, originLatitude]);
    tripBounds.extend([destinationLongitude, destinationLatitude]);
    map.resize();
    map.fitBounds(tripBounds, { padding: 64, maxZoom: 16, duration: 0 });

    const coordinates = `${originLongitude},${originLatitude};${destinationLongitude},${destinationLatitude}`;
    fetch(`https://router.project-osrm.org/route/v1/driving/${coordinates}?overview=full&geometries=geojson&steps=false`, {
      signal: controller.signal
    })
      .then((response) => {
        if (!response.ok) throw new Error(`Routing service returned HTTP ${response.status}`);
        return response.json();
      })
      .then((result) => {
        const route = result.code === 'Ok' ? result.routes?.[0] : null;
        if (!route?.geometry?.coordinates?.length) throw new Error('No road route found');
        map.addSource(sourceId, { type: 'geojson', data: route.geometry });
        map.addLayer({
          id: casingLayerId,
          type: 'line',
          source: sourceId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#ffffff', 'line-width': 10, 'line-opacity': 0.95 }
        }, 'driver-location-halo');
        map.addLayer({
          id: routeLayerId,
          type: 'line',
          source: sourceId,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: { 'line-color': '#235fbd', 'line-width': 5, 'line-opacity': 0.95 }
        }, 'driver-location-halo');
        const routeBounds = new LngLatBounds();
        routeBounds.extend([originLongitude, originLatitude]);
        routeBounds.extend([destinationLongitude, destinationLatitude]);
        route.geometry.coordinates.forEach((coordinate) => routeBounds.extend(coordinate));
        map.resize();
        map.fitBounds(routeBounds, { padding: 64, maxZoom: 16, duration: 0 });
        setRouteStatus('ready');
      })
      .catch((error) => {
        if (error.name !== 'AbortError') setRouteStatus('error');
      });

      return () => controller.abort();
  }, [mapReady, originLatitude, originLongitude, destinationLatitude, destinationLongitude]);

  return <div className="maplibre-map-wrapper">
      <div ref={mapContainerRef} className="maplibre-map" />
    {routeStatus && <div className={`map-status map-status-${routeStatus}`} role="status" aria-live="polite">
      {routeStatus === 'loading' ? 'Calculando ruta por calles…' : routeStatus === 'ready' ? 'Ruta vial' : 'Ruta vial no disponible'}
    </div>}
  </div>;
}

function createMapMarker(type) {
  const marker = document.createElement('div');
  marker.className = `trip-map-marker trip-map-marker-${type}`;
  marker.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'trip-map-marker-label';
  label.textContent = type === 'pickup' ? 'Origen' : 'Destino';
  marker.append(label);
  return marker;
}

export function Guidance({ trip }) {
  if (!trip) return <div className="empty-state compact-empty"><div><strong>Seguimiento en tiempo real</strong><p>Al crear un viaje, el estado y la posición se actualizarán aquí.</p></div></div>;
  return <>
    <Detail label="Estado actual">{statusLabel(trip.status)}</Detail>
    <Detail label="Chofer asignado">{trip.driverId ? trip.driverName || 'Asignado' : 'Pendiente'}</Detail>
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
