# Modelo de dominio

AppUrbe representa al usuario, el viaje, el chofer, su vehículo y las
cancelaciones como entidades de negocio independientes de Express y PostgreSQL.

## Diagrama general

Usuario
  ├── Pasajero
  ├── Chofer ── Vehículo
  ├── Operador
  └── Administrador

Pasajero ── solicita ── Viaje ── asignado a ── Chofer
                        │
                        ├── Origen
                        ├── Destino
                        ├── Estado actual
                        ├── Historial de estados
                        ├── Penalidad de cancelación
                        └── Cobro simulado
```

## Entidades

### Usuario

Identidad con UUID, nombre, correo, contraseña derivada con Argon2id, estado
activo, rol y permisos.

Roles:

| Rol | Responsabilidad |
|---|---|
| `pasajero` | Solicita, consulta y cancela sus viajes |
| `chofer` | Mantiene perfil y vehículo, recibe viajes y actualiza posición |
| `operador` | Consulta viajes en curso y puede cancelar con motivo |
| `administrador` | Habilita choferes y administra parámetros |

### Viaje

Contiene pasajero, origen, destino, fecha opcional, chofer asignado y estado
actual. También puede incluir el registro de cancelación con estado anterior,
actor, motivo, penalidad y moneda.

Estados:

```text
REQUESTED
  -> DISPATCHING
  -> ASSIGNED
  -> DRIVER_ARRIVING
  -> DRIVER_ARRIVED
  -> IN_PROGRESS
  -> COMPLETED

REQUESTED/DISPATCHING/ASSIGNED/DRIVER_ARRIVING/DRIVER_ARRIVED
  -> CANCELLED_BY_PASSENGER

ASSIGNED/DRIVER_ARRIVING/DRIVER_ARRIVED/IN_PROGRESS
  -> CANCELLED_BY_DRIVER

REQUESTED/DISPATCHING/ASSIGNED/DRIVER_ARRIVING/DRIVER_ARRIVED/IN_PROGRESS
  -> CANCELLED_BY_OPERATOR

DISPATCHING -> NO_DRIVERS_AVAILABLE
```

Las transiciones son explícitas en `TRANSICIONES` y una transición no incluida
se rechaza como conflicto de estado.

### Chofer

Tiene licencia, vencimiento, habilitación administrativa, disponibilidad,
vehículo activo y posición actual.

Un chofer habilitado y disponible puede recibir ofertas. Un chofer con un viaje
activo no puede aceptar otro; esta regla se combina con la asignación única del
viaje y la actualización atómica de PostgreSQL.

### Oferta

Cada oferta existe durante un plazo configurable entre 15 y 30 segundos. Expira
en el servidor, avanza al siguiente candidato y deja el viaje en
`NO_DRIVERS_AVAILABLE` si se agotan los candidatos.

### Cobro

El cobro simulado es idempotente por viaje. La tarifa se representa con enteros
de la moneda o parámetros enteros; el monto final se calcula en el servidor.

### Cancelación

Una cancelación conserva:

- Estado anterior.
- Tipo de actor.
- Identificador del actor.
- Motivo.
- Penalidad calculada.
- Momento de ocurrencia.

Para el pasajero la penalidad actual es cero hasta que el chofer marca que llegó
al origen (`DRIVER_ARRIVED`). Desde ese estado se aplica la penalidad
configurable `PENALIDAD_CANCELACION_LLEGADA_ARS`, por defecto 1000 ARS.
Las penalidades positivas guardan su estado de pago simulado y la fecha de
registro en el evento de cancelación; esto no procesa un cargo real.

Las cancelaciones de pasajero y chofer cuentan para el límite configurable.
Las cancelaciones realizadas por operador no cuentan. Cuando se supera el
límite dentro de `PERIODO_CANCELACIONES_DIAS`, el usuario recibe un bloqueo
durante `BLOQUEO_CANCELACIONES_HORAS`.

## Invariantes

1. Un viaje solo tiene un chofer asignado.
2. Un chofer no acepta dos viajes activos al mismo tiempo.
3. Dos choferes no pueden confirmar simultáneamente el mismo viaje.
4. Una transición inválida no cambia el estado.
5. La cancelación y la aceptación usan operaciones protegidas en PostgreSQL.
6. Los reintentos idempotentes no duplican cancelaciones, penalidades ni cobros.
7. El precio se calcula en el servidor y no acepta un monto enviado por cliente.
8. El seguimiento solo devuelve viajes propios o los autorizados por asignación.

