import { useEffect, useRef, useState } from 'react';
import { toCoordinate } from '../../utils/coordinates.js';
import { hasValidLocation } from '../../utils/trips.js';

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
          placeholder={type === 'origin' ? 'Buscá la dirección donde te buscamos' : 'Buscá la dirección de destino'}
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
        <p className="location-selection-hint">Escribí una dirección o lugar y elegí un resultado para confirmar este punto en el mapa.</p>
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
