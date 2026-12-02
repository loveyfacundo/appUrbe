CREATE TABLE IF NOT EXISTS ofertas_asignacion (
  viaje_id UUID PRIMARY KEY REFERENCES viajes(id) ON DELETE CASCADE,
  candidatos JSONB NOT NULL CHECK (jsonb_typeof(candidatos) = 'array'),
  indice INTEGER NOT NULL DEFAULT 0 CHECK (indice >= 0),
  vence_en TIMESTAMPTZ NOT NULL,
  estado VARCHAR(16) NOT NULL CHECK (
    estado IN ('ACTIVE', 'EXHAUSTED', 'ACCEPTED', 'CANCELLED')
  ),
  creado_en TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ofertas_asignacion_vencimiento_idx
  ON ofertas_asignacion (vence_en)
  WHERE estado = 'ACTIVE';
