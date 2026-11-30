# Usamos una política transaccional para cancelaciones y penalidades

- **Estado:** Aceptado
- **Fecha:** 14/11/2026
- **Participantes:** Vernengo Hipólito y Lovey Facundo

## Contexto

La variante obligatoria del Grupo 5 exige calcular penalidades según el estado
del viaje y el actor que cancela. También debe limitar cancelaciones repetidas
y bloquear temporalmente al usuario que excede el límite.

Existe una carrera porque la cancelación puede llegar mientras el chofer marca
que llegó o inicia el viaje. El estado que gana determina la penalidad y la
transición válida. Si las operaciones se leen y escriben por separado, pueden
quedar dos efectos basados en estados diferentes o una penalidad que no
corresponda al estado registrado.

## Opciones consideradas

### Opción A: leer el estado y actualizar después

El caso de uso consulta el viaje, decide la cancelación y luego escribe el
estado nuevo.

**Ventajas:**

- Código sencillo de leer.
- Requiere menos bloqueo de base.

**Desventajas:**

- Dos operaciones pueden leer el mismo estado obsoleto.
- Se puede calcular una penalidad incorrecta si otra transición gana primero.
- Permite inconsistencias de estado e historial.

### Opción B: bloquear la fila del viaje y evaluar dentro de la transacción

`SELECT ... FOR UPDATE` bloquea la fila del viaje. Después se vuelve a leer su
estado y se calcula la cancelación antes de confirmar.

**Ventajas:**

- El estado leído y el efecto quedan en la misma operación.
- El resultado puede ser cancelado o cambiado a llegada/inicio según el orden.
- Facilita registrar estado anterior y penalidad en el mismo historial.

**Desventajas:**

- Los pedidos concurrentes esperan el bloqueo.
- Las transacciones deben ser cortas.
- Redis no sustituye la integridad persistente.

### Opción C: actualización condicional sin histórico transaccional

Modificar únicamente la fila del viaje si el estado coincide.

**Ventajas:**

- Operación simple y corta.
- Puede rechazar carreras con una fila no modificada.

**Desventajas:**

- No garantiza por sí sola que historial, bloqueo y penalidad cambien juntos.
- El cálculo del límite puede quedar fuera de la transacción.
- Es más fácil producir efectos parciales.

## Decisión

Usamos PostgreSQL para cancelar dentro de una operación transaccional que
bloquea o protege la fila del viaje, vuelve a verificar el estado permitido,
calcula la penalidad y registra el resultado. Redis protege el bloqueo a nivel
del viaje y PostgreSQL conserva la integridad persistente.

Las variables configurables son:

- `PENALIDAD_CANCELACION_LLEGADA_ARS`
- `LIMITE_CANCELACIONES`
- `PERIODO_CANCELACIONES_DIAS`
- `BLOQUEO_CANCELACIONES_HORAS`

La penalidad solo corresponde al pasajero que cancela desde
`DRIVER_ARRIVING`. Las cancelaciones de pasajero y chofer cuentan para el
límite; las de operador no.

## Consecuencias

La cancelación deja como resultado válido una de las transiciones competidoras:
viaje cancelado o viaje avanzado a la llegada/inicio. No puede quedar una
penalidad incompatible con el estado previo ni dos efectos idempotentes.

Los reintentos usan `Idempotency-Key` y no duplican penalidades ni historial.
Las cancelaciones registradas alimentan una ventana móvil y pueden crear un
bloqueo temporal persistente.

El costo es más trabajo transaccional y más presión sobre las filas concurrentes.
Debemos mantener transacciones cortas, índices temporales adecuados y pruebas
reales con PostgreSQL.

## Qué nos haría cambiar de decisión

Revisaríamos la decisión si las mediciones muestran esperas largas por fila,
si el orden de los bloqueos introduce interbloqueos o si el límite por usuario
requiere una política distribuida que PostgreSQL no pueda sostener de forma
adecuada. Cualquier cambio debe conservar estado previo, penalidad e
idempotencia dentro de la misma operación.

