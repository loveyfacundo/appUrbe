ALTER TABLE historial_estados_viaje
  ADD COLUMN IF NOT EXISTS penalidad_pagada BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS penalidad_pagada_en TIMESTAMPTZ;

DO $$
BEGIN
  ALTER TABLE historial_estados_viaje
    ADD CONSTRAINT historial_penalidad_pago_coherente
    CHECK (
      (penalidad_pagada = FALSE AND penalidad_pagada_en IS NULL) OR
      (penalidad_pagada = TRUE AND penalidad_pagada_en IS NOT NULL)
    );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

CREATE INDEX IF NOT EXISTS historial_penalidades_pendientes_idx
  ON historial_estados_viaje (viaje_id, ocurrido_en DESC)
  WHERE estado = 'CANCELLED_BY_PASSENGER' AND penalidad_ars > 0;
