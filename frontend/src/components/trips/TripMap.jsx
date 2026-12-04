import { useEffect, useRef, useState } from 'react';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, setWorkerUrl } from 'maplibre-gl';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { toCoordinate } from '../../utils/coordinates.js';
import { fetchRoadGeometry, isValidRoadGeometry } from '../../utils/routing.js';

setWorkerUrl(mapLibreWorkerUrl);

export default function TripMap({ trip, liveLocation, routeStart, routeEnd, routeLegKey }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);
  const driverMarkerRef = useRef(null);
  const routeCoordinatesRef = useRef([]);
  const currentLocation = trip?.location || liveLocation;
  const latestLocationRef = useRef(currentLocation);
  latestLocationRef.current = currentLocation;
  const [routeStartAnchor, setRouteStartAnchor] = useState(null);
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
      attributionControl: { compact: false }
    });
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    mapInstanceRef.current = map;
    map.once('load', () => setMapReady(true));
    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => map.resize())
      : null;
    resizeObserver?.observe(mapContainerRef.current);

    return () => {
      resizeObserver?.disconnect();
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      driverMarkerRef.current?.remove();
      driverMarkerRef.current = null;
      map.remove();
      mapInstanceRef.current = null;
    };
  }, []);

  const originLatitude = toCoordinate(trip?.origin?.latitude);
  const originLongitude = toCoordinate(trip?.origin?.longitude);
  const destinationLatitude = toCoordinate(trip?.destination?.latitude);
  const destinationLongitude = toCoordinate(trip?.destination?.longitude);
  const lineStart = routeLegKey
    ? routeStartAnchor || routeStart || trip?.location
    : trip?.origin;
  const lineEnd = routeEnd || trip?.destination;
  const lineStartLatitude = toCoordinate(lineStart?.latitude);
  const lineStartLongitude = toCoordinate(lineStart?.longitude);
  const lineEndLatitude = toCoordinate(lineEnd?.latitude);
  const lineEndLongitude = toCoordinate(lineEnd?.longitude);

  useEffect(() => {
    // On the pickup leg, starting at the passenger's origin creates a
    // zero-length route. Wait for the driver's actual location instead.
    setRouteStartAnchor(routeLegKey ? (routeStart || trip?.location || null) : null);
  }, [routeLegKey]);

  useEffect(() => {
    if (routeLegKey && !routeStartAnchor && hasCoordinates(routeStart)) setRouteStartAnchor(routeStart);
  }, [routeLegKey, routeStart?.latitude, routeStart?.longitude, routeStartAnchor]);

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
    const map = mapInstanceRef.current;
    if (!map || !mapReady) return;
    const latitude = toCoordinate(currentLocation?.latitude);
    const longitude = toCoordinate(currentLocation?.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
      driverMarkerRef.current?.remove();
      driverMarkerRef.current = null;
      return;
    }

    const coordinates = [longitude, latitude];
    if (driverMarkerRef.current) {
      driverMarkerRef.current.setLngLat(coordinates);
      return;
    }
    if (liveLocation && !trip?.location) {
      map.easeTo({ center: coordinates, zoom: Math.max(map.getZoom(), 15), duration: 0 });
    }
    driverMarkerRef.current = new Marker({
      element: createMapMarker('driver'),
      anchor: 'center'
    })
      .setLngLat(coordinates)
      .setPopup(new Popup({ offset: 28, closeButton: false }).setText('Ubicación en tiempo real del chofer'))
      .addTo(map);
  }, [mapReady, currentLocation?.latitude, currentLocation?.longitude]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !mapReady) return undefined;

    const sourceId = 'trip-route';
    const casingLayerId = 'trip-route-casing';
    const routeLayerId = 'trip-route-line';
    if (map.getLayer(routeLayerId)) map.removeLayer(routeLayerId);
    if (map.getLayer(casingLayerId)) map.removeLayer(casingLayerId);
    if (map.getSource(sourceId)) map.removeSource(sourceId);

    if (!Number.isFinite(lineStartLatitude) || !Number.isFinite(lineStartLongitude) ||
        !Number.isFinite(lineEndLatitude) || !Number.isFinite(lineEndLongitude)) {
      setRouteStatus('');
      return undefined;
    }

    const controller = new AbortController();
    setRouteStatus('loading');
    routeCoordinatesRef.current = [];
    const tripBounds = new LngLatBounds();
    tripBounds.extend([lineStartLongitude, lineStartLatitude]);
    tripBounds.extend([lineEndLongitude, lineEndLatitude]);
    map.resize();
    map.fitBounds(tripBounds, { padding: 64, maxZoom: 16, duration: 0 });

    const savedEstimate = !routeLegKey && isValidRoadGeometry(trip?.routeGeometry);
    const routeRequest = savedEstimate
      ? Promise.resolve(trip.routeGeometry)
      : fetchRoadGeometry(
        { latitude: lineStartLatitude, longitude: lineStartLongitude },
        { latitude: lineEndLatitude, longitude: lineEndLongitude },
        { signal: controller.signal }
      );
    routeRequest.then((geometry) => {
      routeCoordinatesRef.current = geometry.coordinates;
      map.addSource(sourceId, { type: 'geojson', data: geometry });
      map.addLayer({
        id: casingLayerId,
        type: 'line',
        source: sourceId,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ffffff', 'line-width': 10, 'line-opacity': 0.95 }
      });
      map.addLayer({
        id: routeLayerId,
        type: 'line',
        source: sourceId,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#235fbd', 'line-width': 5, 'line-opacity': 0.95 }
      });
      const routeBounds = new LngLatBounds();
      routeBounds.extend([lineStartLongitude, lineStartLatitude]);
      routeBounds.extend([lineEndLongitude, lineEndLatitude]);
      geometry.coordinates.forEach((coordinate) => routeBounds.extend(coordinate));
      const latestLocation = latestLocationRef.current;
      if (hasCoordinates(latestLocation)) {
        routeBounds.extend([toCoordinate(latestLocation.longitude), toCoordinate(latestLocation.latitude)]);
      }
      map.resize();
      map.fitBounds(routeBounds, { padding: 64, maxZoom: 16, duration: 0 });
      setRouteStatus('ready');
    }).catch((error) => {
      if (error.name !== 'AbortError') setRouteStatus('error');
    });

    return () => controller.abort();
  }, [mapReady, lineStartLatitude, lineStartLongitude, lineEndLatitude, lineEndLongitude, routeLegKey, trip?.id]);

  const canCenterOnDriver = hasCoordinates(currentLocation);

  function centerOnDriver() {
    const map = mapInstanceRef.current;
    if (!map || !mapReady || !canCenterOnDriver) return;
    const latitude = toCoordinate(currentLocation.latitude);
    const longitude = toCoordinate(currentLocation.longitude);
    map.resize();
    map.easeTo({
      center: [longitude, latitude],
      zoom: Math.max(map.getZoom(), 16),
      duration: 450
    });
  }

  return <div className="maplibre-map-wrapper">
    <div ref={mapContainerRef} className="maplibre-map" />
    {routeStatus && <div className={`map-status map-status-${routeStatus}`} role="status" aria-live="polite">
      {routeStatus === 'loading' ? 'Calculando ruta por calles…' : routeStatus === 'ready' ? 'Ruta vial' : 'Ruta vial no disponible'}
    </div>}
    {canCenterOnDriver && (
      <button
        type="button"
        className="map-center-driver-btn"
        onClick={centerOnDriver}
        disabled={!mapReady}
        aria-label="Centrar mapa en la ubicación del chofer"
        title="Centrar en la ubicación del chofer"
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="7" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none" />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
        </svg>
        <span>Centrar en chofer</span>
      </button>
    )}
    {(trip?.driverId || liveLocation) && !canCenterOnDriver && <div className="map-driver-status" role="status" aria-live="polite">
      Esperando ubicación GPS del chofer
    </div>}
  </div>;
}

function hasCoordinates(point) {
  const latitude = toCoordinate(point?.latitude);
  const longitude = toCoordinate(point?.longitude);
  return Number.isFinite(latitude) && latitude >= -90 && latitude <= 90 &&
    Number.isFinite(longitude) && longitude >= -180 && longitude <= 180;
}

function createMapMarker(type) {
  const marker = document.createElement('div');
  marker.className = `trip-map-marker trip-map-marker-${type}`;
  marker.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'trip-map-marker-label';
  label.textContent = ({ pickup: 'Origen', destination: 'Destino', driver: 'Chofer' })[type];
  marker.append(label);
  return marker;
}
