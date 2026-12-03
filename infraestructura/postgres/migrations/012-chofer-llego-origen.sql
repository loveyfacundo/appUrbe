INSERT INTO estados_viaje (codigo, descripcion, terminal)
VALUES ('DRIVER_ARRIVED', 'Driver arrived at origin', FALSE)
ON CONFLICT (codigo) DO NOTHING;

DROP INDEX IF EXISTS viajes_un_conductor_activo_idx;

CREATE UNIQUE INDEX viajes_un_conductor_activo_idx
  ON viajes (conductor_id)
  WHERE conductor_id IS NOT NULL
    AND estado IN ('ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS');
