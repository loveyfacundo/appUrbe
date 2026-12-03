ALTER TABLE bloqueos_cancelacion
  ADD COLUMN IF NOT EXISTS intentos_reiniciados_en TIMESTAMPTZ;
