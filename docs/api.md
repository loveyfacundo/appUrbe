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

La estimación recibe origen y destino. El precio se calcula siempre en el
servidor.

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
| POST | `/api/v1/viajes` | Pasajero |
| GET | `/api/v1/viajes/ofertas` | Chofer |
| POST | `/api/v1/viajes/:tripId/ofertas/respuesta` | Chofer al que se ofreció el viaje |
| GET | `/api/v1/viajes/:tripId` | Pasajero dueño, chofer asignado u operador |
| GET | `/api/v1/viajes/:tripId/ubicacion` | Pasajero dueño o chofer asignado |
| GET | `/api/v1/viajes/:tripId/seguimiento` | Pasajero dueño o chofer asignado |
| GET | `/api/v1/viajes/:tripId/seguimiento/eventos` | Pasajero dueño o chofer asignado, SSE |
| POST | `/api/v1/viajes/:tripId/asignacion` | Chofer con una oferta activa |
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
  "scheduledAt": null
}
```

Al crear un viaje inmediato, el servidor busca choferes con ubicación vigente
dentro de un radio de 5 km del origen, ordenados por distancia mediante PostGIS.
La respuesta mantiene `201` y refleja `DISPATCHING` si se emitió una oferta, o
`NO_DRIVERS_AVAILABLE` si no hay candidatos. Los choferes consultan sus ofertas
pendientes con `GET /api/v1/viajes/ofertas`; el resultado contiene el origen,
el destino, la distancia y el vencimiento, pero no datos del pasajero.
Una solicitud con `scheduledAt` futuro permanece en `REQUESTED`; el despacho
programado automático no forma parte de este flujo.

El chofer ofrecido acepta o rechaza con `POST
/api/v1/viajes/:tripId/ofertas/respuesta`, usando `Idempotency-Key` y un cuerpo
`{"accept":true}` o `{"accept":false}`. Al rechazar o vencer la oferta, el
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

Ejemplo de actualización de estado:

```json
{
  "status": "IN_PROGRESS",
  "distanceKm": 5.2,
  "durationMinutes": 18
}
```

## Estados y códigos comunes

Estados: `REQUESTED`, `DISPATCHING`, `ASSIGNED`, `DRIVER_ARRIVING`,
`IN_PROGRESS`, `COMPLETED`, `NO_DRIVERS_AVAILABLE`, `CANCELLED_BY_PASSENGER`,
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