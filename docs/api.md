# API HTTP

La API pública usa Express y JSON. Las rutas que empiezan con
`/api/v1/` requieren autenticación JWT salvo que se indique lo contrario.
Todas las respuestas de error deben incluir `code`, `message`, `correlationId`
y `details`, sin exponer stack trace ni detalles internos de SQL.

Los encabezados relevantes son:

- `Authorization: Bearer <token>`
- `Idempotency-Key: <clave>`
- `X-Correlation-Id: <identificador>`

## Identidad

| Método | Ruta | Acceso | Respuesta principal |
|---|---|---|---|
| POST | `/api/v1/identidad/registro` | Público | `201` sesión |
| POST | `/api/v1/identidad/login` | Público | `200` sesión |
| POST | `/api/v1/identidad/bootstrap/administrador` | Token inicial | `201` administrador |
| POST | `/api/v1/identidad/usuarios` | Administrador | `201` usuario |

Ejemplo de registro:

```json
{
  "name": "Pasajero Demo",
  "email": "pasajero.demo@appurbe.test",
  "password": "Demo1234",
  "role": "pasajero"
}
```

Campos no declarados, tipos inválidos y formatos incorrectos se rechazan.

## Tarifas

| Método | Ruta | Acceso | Respuesta |
|---|---|---|---|
| POST | `/api/v1/tarifas/estimacion` | Usuario autenticado | `200` estimación |

La estimación recibe origen y destino. El servidor calcula el precio con la
distancia y duración de una ruta vial y devuelve `quoteId`, `distanceKm`,
`estimatedMinutes` y `routeGeometry`, además del monto y su vencimiento. El
servicio de rutas se configura con `ROUTING_API_URL`.

## Choferes y flota

| Método | Ruta | Acceso |
|---|---|---|
| POST | `/api/v1/conductores/perfil` | Chofer |
| POST | `/api/v1/conductores/vehiculos` | Chofer |
| PATCH | `/api/v1/conductores/:conductorId/habilitacion` | Administrador |
| PATCH | `/api/v1/conductores/:conductorId/disponibilidad` | Chofer dueño |
| POST | `/api/v1/conductores/:conductorId/ubicacion` | Chofer dueño |
| GET | `/api/v1/flota/disponibles/cercanos` | Usuario autorizado |
| GET | `/api/v1/conductores/:conductorId/habilitacion` | Chofer o administrador |

## Viajes

| Método | Ruta | Acceso |
|---|---|---|
| GET | `/api/v1/viajes/politica-cancelaciones` | Usuario autenticado |
| POST | `/api/v1/viajes` | Pasajero |
| GET | `/api/v1/viajes/ofertas` | Chofer |
| POST | `/api/v1/viajes/:tripId/ofertas/respuesta` | Chofer al que se ofreció el viaje |
| GET | `/api/v1/viajes/:tripId` | Pasajero dueño, chofer asignado u operador |
| GET | `/api/v1/viajes/:tripId/ubicacion` | Pasajero dueño |
| GET | `/api/v1/viajes/:tripId/seguimiento` | Pasajero dueño o chofer asignado |
| GET | `/api/v1/viajes/:tripId/seguimiento/eventos` | Pasajero dueño o chofer asignado, SSE |
| GET | `/api/v1/viajes/ofertas/actual` | Chofer |
| POST | `/api/v1/viajes/:tripId/oferta` | Chofer destinatario |
| POST | `/api/v1/viajes/:tripId/asignacion` | Chofer con una oferta activa (ruta compatible) |
| POST | `/api/v1/viajes/:tripId/cancelacion` | Pasajero, chofer asignado u operador |
| PATCH | `/api/v1/viajes/:tripId/estado` | Chofer asignado u operador autorizado |
| GET | `/api/v1/viajes/historial/pasajero` | Pasajero |
| GET | `/api/v1/viajes/historial/conductor` | Chofer |
| GET | `/api/v1/viajes/operador/en-curso` | Operador |

Ejemplo de solicitud:

```json
{
  "origin": {
    "latitude": -27.451,
    "longitude": -58.986,
    "address": "Punto de partida"
  },
  "destination": {
    "latitude": -27.469,
    "longitude": -58.976,
    "address": "Destino"
  },
  "scheduledAt": null,
  "quoteId": "7d9f9e3e-4d4d-4c64-bc37-32f3d9b1ce4a"
}
```

Se puede incluir el `quoteId` devuelto por la estimación para confirmar el
mismo recorrido, distancia y tarifa. La cotización vence a los 5 minutos y
solo se acepta una vez.

Al crear un viaje inmediato, el servidor busca choferes con ubicación vigente
dentro de un radio de 5 km del origen, ordenados por distancia mediante PostGIS.
La respuesta mantiene `201` y refleja `DISPATCHING` si se emitió una oferta, o
`NO_DRIVERS_AVAILABLE` si no hay candidatos. Los choferes consultan sus ofertas
pendientes con `GET /api/v1/viajes/ofertas/actual`; la respuesta incluye la
oferta vigente y el viaje con origen, destino, tarifa estimada y datos del
pasajero. `GET /api/v1/viajes/ofertas` se conserva como ruta compatible y
devuelve la lista de ofertas sin datos del pasajero.
Una solicitud con `scheduledAt` futuro permanece en `REQUESTED`; el despacho
programado automático no forma parte de este flujo.

El chofer ofrecido acepta o rechaza con `POST /api/v1/viajes/:tripId/oferta`,
usando `Idempotency-Key` y un cuerpo `{"accept":true}` o `{"accept":false}`.
La ruta compatible `POST /api/v1/viajes/:tripId/ofertas/respuesta` conserva el
formato anterior de respuesta. Al rechazar o vencer la oferta, el
despacho pasa al siguiente candidato cercano. La aceptación valida y marca la oferta como aceptada en la misma transacción
que asigna el viaje. Con PostgreSQL, el orden de candidatos, destinatario y
vencimiento se persisten en `ofertas_asignacion` y las ofertas activas se
recuperan al iniciar el servicio. Sin `DATABASE_URL`, el adaptador en memoria
se conserva para desarrollo y pruebas, y las ofertas no sobreviven a reinicios.

Ejemplo de cancelación:

```json
{
  "reason": "Ya no necesito el viaje"
}
```

La cancelación es terminal; un reintento con la misma clave de idempotencia devuelve la respuesta original.

La política se consulta en `GET /api/v1/viajes/politica-cancelaciones` y devuelve
`passengerPenaltyAtDriverArrived` (ARS), `maxCancellations`, `periodDays` y
`blockHours`. Por defecto, la penalidad para el pasajero es ARS 1000 al cancelar
en `DRIVER_ARRIVED`, después de que el chofer marca que llegó al origen. El
pasajero puede cancelar sin penalidad en `REQUESTED`, `DISPATCHING`, `ASSIGNED`
o `DRIVER_ARRIVING`, y con penalidad en `DRIVER_ARRIVED`. El chofer asignado
puede cancelar en `ASSIGNED`, `DRIVER_ARRIVING`, `DRIVER_ARRIVED` o `IN_PROGRESS`
y no recibe penalidad. Las cancelaciones de
pasajero y chofer cuentan para el límite de 3 cada 30 días; al alcanzar ese
límite se bloquean nuevas cancelaciones durante 24 horas. Las cancelaciones de
operador no cuentan para el límite. Estos valores pueden cambiarse con
`PENALIDAD_CANCELACION_LLEGADA_ARS`, `LIMITE_CANCELACIONES`,
`PERIODO_CANCELACIONES_DIAS` y `BLOQUEO_CANCELACIONES_HORAS`.

La respuesta de cancelación conserva el contrato del viaje e incluye un objeto
`cancellation` con `actorType`, `previousStatus`, `penaltyAmount`, `currency`,
`reason` y `occurredAt`; puede incluir `actorId`. El monto devuelto es la
penalidad efectivamente aplicada, que puede ser cero.

El pasajero puede consultar sus penalidades en `GET /api/v1/viajes/penalidades`.
El endpoint incluye pendientes y pagadas. `POST /api/v1/viajes/penalidades/{tripId}/pago`
registra el pago simulado de una penalidad propia; no procesa un cargo real y
puede repetirse sin duplicar el efecto.

Ejemplo de actualización de estado:

```json
{
  "status": "IN_PROGRESS",
  "distanceKm": 5.2,
  "durationMinutes": 18
}
```

Respuesta a una oferta:

```json
{
  "accept": true
}
```

Los viajes nuevos se ofrecen automáticamente a conductores disponibles. La
oferta actual incluye el punto de recogida y el destino; el conductor no tiene
que ingresar el ID del viaje. Incluye la tarifa estimada calculada por el
servidor y el nombre completo del pasajero. El precio enviado por el navegador
no se considera autoritativo.

Los contratos de viaje devuelven `estimatedAmount` y `currency`; al completar
el recorrido también devuelven `finalAmount`. Los historiales incluyen el
monto por viaje y el nombre de la otra persona. Cuando hay un chofer asignado,
el pasajero también recibe `driverName` y, durante el viaje activo, `vehicle`
(marca, modelo, año y patente). El acceso a estos datos sigue limitado a los participantes
autorizados del viaje. El total del historial suma únicamente viajes completados
con monto final registrado.

## Estados y códigos comunes

Estados: `REQUESTED`, `DISPATCHING`, `ASSIGNED`, `DRIVER_ARRIVING`,
`DRIVER_ARRIVED`, `IN_PROGRESS`, `COMPLETED`, `NO_DRIVERS_AVAILABLE`, `CANCELLED_BY_PASSENGER`,
`CANCELLED_BY_DRIVER` y `CANCELLED_BY_OPERATOR`.

| Código | Uso |
|---|---|
| `200` | Operación realizada |
| `201` | Recurso creado |
| `400` | Formato o encabezado incorrecto |
| `401` | Credenciales o token inválido |
| `403` | Rol o permiso insuficiente |
| `404` | Recurso inexistente o ajeno |
| `409` | Conflicto de estado o carrera |
| `422` | Validación de entrada |
| `429` | Límite de solicitudes excedido |
| `503` | Dependencia o servicio no disponible |

Los límites se cuentan por minuto y por usuario autenticado, separados entre
viajes, flota y cotizaciones. Viajes y flota permiten 120 solicitudes por
minuto; cotizaciones, 60. No hay un límite diario por chofer y la actividad de
un usuario no consume el cupo de otro.

La cancelación usa una clave de idempotencia única por intención. Reutilizar la
misma clave con otro viaje o motivo se rechaza.

## Seguimiento SSE

`GET /api/v1/viajes/:tripId/seguimiento/eventos` devuelve
`text/event-stream`.

El primer evento `snapshot` contiene el estado actual y la última posición
disponible. Los eventos posteriores tienen el tipo `update`. Si la conexión
se corta, el cliente debe volver a conectarse y recibe nuevamente una
instantánea antes de continuar con actualizaciones.

Solo el pasajero dueño y el chofer asignado pueden recibir el seguimiento.
El mapa del chofer muestra el punto de recogida indicado por el pasajero y la
ubicación en vivo del propio chofer. La ubicación actual del pasajero no se
transmite.