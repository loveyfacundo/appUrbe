import { useEffect, useRef, useState } from 'react';
import { LngLatBounds, Map as MapLibreMap, Marker, NavigationControl, Popup, setWorkerUrl } from 'maplibre-gl';
import mapLibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { toCoordinate } from '../../utils/coordinates.js';
import { fetchRoadGeometry, isValidRoadGeometry } from '../../utils/routing.js';

setWorkerUrl(mapLibreWorkerUrl);

export default function TripMap({ trip }) {
  const mapContainerRef = useRef(null);
  const mapInstanceRef = useRef(null);
  const markersRef = useRef([]);
  const driverMarkerRef = useRef(null);
  const driverPositionFitRef = useRef(null);
  const routeCoordinatesRef = useRef([]);
  const latestLocationRef = useRef(trip?.location);
  latestLocationRef.current = trip?.location;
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

    return () => {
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
    const latitude = toCoordinate(trip?.location?.latitude);
    const longitude = toCoordinate(trip?.location?.longitude);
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
    driverMarkerRef.current = new Marker({
      element: createMapMarker('driver'),
      anchor: 'center'
    })
      .setLngLat(coordinates)
      .setPopup(new Popup({ offset: 28, closeButton: false }).setText('Ubicación en tiempo real del chofer'))
      .addTo(map);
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
    routeCoordinatesRef.current = [];
    const tripBounds = new LngLatBounds();
    tripBounds.extend([originLongitude, originLatitude]);
    tripBounds.extend([destinationLongitude, destinationLatitude]);
    map.resize();
    map.fitBounds(tripBounds, { padding: 64, maxZoom: 16, duration: 0 });

    const savedEstimate = !trip?.id && isValidRoadGeometry(trip?.routeGeometry);
    const routeRequest = savedEstimate
      ? Promise.resolve(trip.routeGeometry)
      : fetchRoadGeometry(
        { latitude: originLatitude, longitude: originLongitude },
        { latitude: destinationLatitude, longitude: destinationLongitude },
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
      routeBounds.extend([originLongitude, originLatitude]);
      routeBounds.extend([destinationLongitude, destinationLatitude]);
      geometry.coordinates.forEach((coordinate) => routeBounds.extend(coordinate));
      const latestLocation = latestLocationRef.current;
      if (trip?.id && hasCoordinates(latestLocation)) {
        routeBounds.extend([toCoordinate(latestLocation.longitude), toCoordinate(latestLocation.latitude)]);
        driverPositionFitRef.current = trip.id;
      }
      map.resize();
      map.fitBounds(routeBounds, { padding: 64, maxZoom: 16, duration: 0 });
      setRouteStatus('ready');
    }).catch((error) => {
      if (error.name !== 'AbortError') setRouteStatus('error');
    });

    return () => controller.abort();
  }, [mapReady, originLatitude, originLongitude, destinationLatitude, destinationLongitude, trip?.id]);

  useEffect(() => {
    const map = mapInstanceRef.current;
    if (!map || !mapReady || !trip?.id ||
        driverPositionFitRef.current === trip.id ||
        !hasCoordinates(trip.location)) return;
    const bounds = new LngLatBounds();
    bounds.extend([originLongitude, originLatitude]);
    bounds.extend([destinationLongitude, destinationLatitude]);
    routeCoordinatesRef.current.forEach((coordinate) => bounds.extend(coordinate));
    bounds.extend([toCoordinate(trip.location.longitude), toCoordinate(trip.location.latitude)]);
    map.resize();
    map.fitBounds(bounds, { padding: 64, maxZoom: 16, duration: 0 });
    driverPositionFitRef.current = trip.id;
  }, [
    mapReady,
    trip?.id,
    trip?.location?.latitude,
    trip?.location?.longitude,
    originLatitude,
    originLongitude,
    destinationLatitude,
    destinationLongitude
  ]);

  return <div className="maplibre-map-wrapper">
    <div ref={mapContainerRef} className="maplibre-map" />
    {routeStatus && <div className={`map-status map-status-${routeStatus}`} role="status" aria-live="polite">
      {routeStatus === 'loading' ? 'Calculando ruta por calles…' : routeStatus === 'ready' ? 'Ruta vial' : 'Ruta vial no disponible'}
    </div>}
    {trip?.driverId && !hasCoordinates(trip.location) && <div className="map-driver-status" role="status" aria-live="polite">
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
