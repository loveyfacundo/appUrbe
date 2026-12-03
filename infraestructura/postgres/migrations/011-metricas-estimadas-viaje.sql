ALTER TABLE viajes
  ADD COLUMN IF NOT EXISTS distancia_estimada_km NUMERIC(8, 3),
  ADD COLUMN IF NOT EXISTS duracion_estimada_minutos NUMERIC(8, 2),
  ADD COLUMN IF NOT EXISTS ruta_estimada_geojson JSONB;
