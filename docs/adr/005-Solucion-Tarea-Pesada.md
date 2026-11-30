# Delegamos el filtrado espacial masivo a PostGIS con índice GiST para evitar el bloqueo del Event Loop

- **Estado:** Aceptado
- **Fecha:** 10/11/2026
- **Participantes:** Vernengo Hipólito y Lovey Facundo

## Contexto

El sistema debe soportar una carga sostenida de cientos de choferes enviando su ubicación periódicamente (al menos 500 choferes cada 2 segundos según la sección 6.6 del PDF), al mismo tiempo que los pasajeros solicitan viajes y el sistema debe encontrar y ordenar choferes cercanos para ofertarles el viaje en tiempo real.

El punto central del problema técnico es el Event Loop de Node.js:
En una aproximación ingenua, calcular la distancia geográfica (mediante fórmulas trigonométricas como Haversine) y ordenar por cercanía a cientos o miles de choferes en memoria dentro del hilo de JavaScript consume tiempo de CPU síncrono. Esto produce lag en el Event Loop y bloquea o degrada inmediatamente la atención de cualquier otra solicitud entrante (como la creación de viajes o el endpoint `/health`).

## Opciones consideradas

Frente a la tarea pesada de procesamiento masivo y búsqueda de cercanía, se evaluaron las siguientes estrategias:

### Opción 1: Procesamiento en el hilo de Node.js (Versión Ingenua en Memoria)
Consultar todas las ubicaciones vigentes en la base de datos sin filtro espacial y realizar el cálculo de distancias trigonométricas y el ordenamiento directamente en JavaScript con funciones de array (`map`, `filter`, `sort`).
- **Ventajas:** Lógica trivial de implementar a nivel código de aplicación; no requiere extensiones en la base de datos ni tipos espaciales.
- **Desventajas:** Transfiere miles de registros por la red desde la base de datos hacia Node.js en cada búsqueda. Ejecuta bucles intensivos de CPU en el único hilo de JavaScript, disparando el lag del Event Loop e incrementando la latencia de asignación a medida que la flota crece.

### Opción 2: Worker Threads (Hilos secundarios de Node.js)
Mover el cálculo matemático de distancias a uno o varios hilos de trabajo mediante el módulo nativo `node:worker_threads`.
- **Ventajas:** Libera el hilo principal de Node.js para que continúe atendiendo solicitudes HTTP sin bloquear el Event Loop.
- **Desventajas:** Sigue requiriendo transferir miles de filas desde la base hacia la aplicación, y además exige copiar o serializar datos a través de mensajes (`postMessage`) o compartir memoria (`SharedArrayBuffer`), agregando sobrecarga de serialización, mayor consumo de memoria y sin resolver la ineficiencia de no filtrar en el motor de persistencia.

### Opción 3: Cola Asincrónica (RabbitMQ)
Publicar las solicitudes de asignación en una cola y procesarlas mediante un consumidor en segundo plano con concurrencia controlada.
- **Ventajas:** Desacopla completamente el ciclo de solicitud HTTP de la resolución de la tarea; absorbe picos de demanda sin saturar el servidor.
- **Desventajas:** La búsqueda de candidatos y asignación de un viaje requiere respuesta síncrona o casi en tiempo real hacia el usuario que acaba de confirmar su viaje. Mover la búsqueda a una cola introduce latencia de procesamiento asincrónico no deseada para el pasajero y exige mecanismos complejos de sincronización para devolver la oferta inmediata.

### Opción 4: Delegación fuera del Event Loop al motor de datos indexado (PostgreSQL con PostGIS e índice GiST)
Mantener la posición actual de cada chofer en una columna de tipo geográfico (`GEOGRAPHY(Point, 4326)`) indexada con **GiST** (Generalized Search Tree). La búsqueda y filtrado de radio se realiza en el motor de base de datos mediante la función nativa `ST_DWithin`, devolviendo a Node.js únicamente los choferes prefiltrados dentro del área de interés.
- **Ventajas:** 
  - El hilo de JavaScript de Node.js realiza únicamente I/O asíncrono no bloqueante (espera de socket a la base de datos), manteniendo el lag del Event Loop en niveles mínimos.
  - La base de datos no recorre la tabla completa: utiliza el índice GiST espacial con complejidad de búsqueda logarítmica.
  - Reduce drásticamente la transferencia de datos entre PostgreSQL y Node.js (solo viajan los candidatos del radio, no toda la flota).
- **Desventajas:** Requiere habilitar y mantener la extensión PostGIS en el contenedor de base de datos; la tasa de actualización de coordenadas espaciales genera costo de reindexación en el índice GiST.

## Decisión

Elegimos la **Opción 4: Delegación fuera del Event Loop mediante PostGIS con índice GiST**, combinada con una política de actualización de ubicaciones indexadas (`repositorio-flota.js`). 

Para cumplir con las exigencias del enunciado y poder contrastar el comportamiento del Event Loop, se mantuvieron implementadas y medibles ambas alternativas en el benchmark del proyecto (`tests/performance/benchmark-flota.js`):
1. **Versión Ingenua (`naive`):** Implementada en `tests/performance/repositorio-flota-ingenuo.js`. Trae todas las ubicaciones y calcula las distancias en el hilo de JavaScript.
2. **Versión Optimizada (`postgis`):** Implementada en `servicios/conductores/src/repositorio-flota.js`. Utiliza `ST_DWithin` sobre índice GiST en PostgreSQL.

## Consecuencias

- **Qué gana el sistema:**
  - El Event Loop de Node.js se mantiene despejado durante las búsquedas: bajo una carga continua de 500 choferes enviando ubicaciones cada 2 segundos y solicitudes simultáneas de viajes, el lag p99 del Event Loop se mantuvo por debajo de 19 ms.
  - La latencia p95 de asignación de viajes se mantuvo en el rango de 30 ms a 48 ms, cumpliendo ampliamente el tiempo límite razonable exigido por el enunciado (< 2.000 ms).
  - Node.js delega el trabajo pesado de cálculo geométrico a rutinas optimizadas en C en el motor de PostgreSQL.
- **Qué pierde el sistema:**
  - Se añade acoplamiento a la extensión PostGIS en PostgreSQL, requiriendo que la imagen de Docker la incluya (`postgis/postgis`).
  - Las escrituras frecuentes de posiciones actualizan el índice espacial GiST, requiriendo dimensionar adecuadamente el pool de conexiones de la base de datos.
- **Qué queda más difícil:**
  - Si la flota crece a decenas de miles de choferes concurrentes, la contención de escrituras sobre la tabla de ubicaciones en PostgreSQL podría saturar el pool de conexiones, obligando a introducir una capa intermedia de caché geográfica en memoria (ej. Redis con comandos geoespaciales o Geohash) para absorber las actualizaciones antes de la persistencia final.

## Qué nos haría cambiar de decisión

Revisaríamos esta decisión si el volumen de choferes superara los 10.000 concurrentes y el costo de escritura/reindexación en PostgreSQL se convirtiera en un cuello de botella de I/O de disco.
