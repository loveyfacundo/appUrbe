# Idempotencia y concurrencia

## Alcance y contrato de idempotencia

Las operaciones HTTP no naturalmente idempotentes que crean recursos o
producen efectos requieren `Idempotency-Key` como UUID. El servidor combina la
clave con la operación y el actor, y almacena una huella SHA-256 del contenido
y la respuesta. Repetir la misma clave y carga devuelve la respuesta original;
reutilizarla con otra carga devuelve `409 Conflict`. PostgreSQL guarda el
efecto y la respuesta en la misma transacción y conserva la clave durante 24
horas. En modo memoria, el contrato se conserva durante la vida del proceso.

| Operación | Clave y efecto protegido | Prueba principal |
|---|---|---|
| Solicitar viaje (`POST /api/v1/viajes`) | Evita duplicar el viaje y `TripRequested`. | `servicios/viajes/tests/casos-uso.test.js`: `solicitar es idempotente y publica TripRequested`; `servicios/viajes/tests/http.test.js`: `HTTP crea, consulta y cancela viajes según el contrato`. |
| Cancelar (`POST /api/v1/viajes/:tripId/cancelacion`) | Evita duplicar transición, penalidad e `TripCancelled`. | `servicios/viajes/tests/casos-uso.test.js`: `la penalidad configurada se aplica tras llegada y el reintento idempotente no duplica el efecto`; prueba HTTP de creación, consulta y cancelación. |
| Aceptar asignación (`POST /api/v1/viajes/:tripId/asignacion`) | Evita reasignar el viaje o publicar otro `DriverAssigned`. | `servicios/viajes/tests/http.test.js`: `HTTP permite que solo un conductor acepte el viaje y deduplica el reintento`. |
| Cambiar estado (`PATCH /api/v1/viajes/:tripId/estado`) | Evita repetir la transición, eventos `TripStarted`/`TripCompleted` y el cobro al finalizar. | `servicios/viajes/tests/http.test.js`: `HTTP permite al conductor asignado avanzar el estado operativo`; `servicios/viajes/tests/casos-uso.test.js`: `completar un viaje con la misma clave no duplica cobro ni eventos externos`. |
| Procesar `DriverAssigned` | Deduplica la entrega usando el `eventId` persistido en la misma transacción. | `servicios/viajes/tests/repositorios-postgres.test.js`: `el consumidor persiste la deduplicación del evento en la misma transacción`. |
| Registro, alta inicial y alta administrativa de usuario | Devuelve la sesión original sin crear usuarios duplicados. | `servicios/identidad/tests/identidad-flota.test.js`: reintentos HTTP concurrentes, reutilización con otra carga y alta inicial. |
| Crear perfil y registrar vehículo | Evita repetir el alta y devuelve el recurso creado. | `servicios/identidad/tests/identidad-flota.test.js`: reintentos HTTP concurrentes y conflictos por carga distinta. |
| Actualizar ubicación | Evita repetir la escritura de ubicación para la misma clave; el repositorio conserva una ubicación actual por conductor. | `servicios/identidad/tests/identidad-flota.test.js`: ciclo HTTP de flota; `servicios/conductores/src/repositorio-flota.js`: upsert transaccional. |

Las operaciones `PATCH` de habilitación y disponibilidad asignan un valor de
estado, por lo que repetir el mismo valor no duplica recursos. Login y
cotización no se consideran operaciones idempotentes de escritura porque no
crean ni modifican recursos.

En PostgreSQL, la transición del viaje y el evento outbox se guardan juntos.
Los consumidores deduplican por `eventId`. Los cobros simulados también se
guardan en PostgreSQL con una clave separada de la clave de transición; una
repetición después de reiniciar el proceso devuelve el mismo cobro. Si falla
el cobro después de finalizar el viaje, el reintento vuelve a intentar
capturarlo sin duplicarlo. Una integración con un proveedor de pagos real
deberá enviarle la misma clave y persistir la referencia que devuelva.

## Concurrencia de cancelación y llegada

`tests/concurrencia/postgres-cancelacion.test.js` prueba carreras directas
contra PostgreSQL; `tests/concurrencia/postgres-cancelacion-http.test.js`
envía 25 solicitudes HTTP de cancelación y 25 de llegada al mismo viaje.
Ambas verifican el estado final, el historial, las transiciones ganadoras y
la penalidad según el orden de bloqueo.

## Ejecución unificada

`npm test` ejecuta `scripts/test-integrations.ps1`, que levanta PostgreSQL,
RabbitMQ y Redis, y corre las pruebas HTTP (incluidos los casos de seguridad)
y de concurrencia, además de las suites unitarias e integración. Incluye
pruebas de idempotencia HTTP, cobros persistentes, recuperación ante fallos y
la carrera de 50 solicitudes.
