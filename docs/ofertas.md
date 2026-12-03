# Ofertas de asignación

Al solicitar un viaje inmediato, se buscan conductores habilitados con ubicación
vigente y cercanos al origen. Se excluyen quienes tengan un viaje activo o una
oferta pendiente. El servidor envía las ofertas de a una; el chofer puede
aceptar o rechazar desde su panel sin ingresar el ID del viaje.

En el panel, al activar la disponibilidad el navegador solicita permiso para
compartir el GPS e inicia las actualizaciones automáticamente cada 3 segundos.
La ubicación se sigue compartiendo mientras el chofer esté disponible; al
desactivar la disponibilidad, la última posición vence en 15 segundos.

El panel consulta su oferta en `GET /api/v1/viajes/ofertas/actual` y responde
en `POST /api/v1/viajes/:tripId/oferta` con `{"accept": true}` o
`{"accept": false}`. Las rutas anteriores `GET /api/v1/viajes/ofertas` y
`POST /api/v1/viajes/:tripId/ofertas/respuesta` se mantienen por compatibilidad.

Cada oferta expira en el servidor aunque el cliente del conductor se desconecte.
Al rechazarse o vencer, se ofrece el viaje al siguiente candidato; cuando no
quedan candidatos, el viaje pasa a `NO_DRIVERS_AVAILABLE`. El plazo se configura
con `OFFER_TTL_SECONDS`, que acepta valores enteros de 15 a 30 segundos y tiene
un valor predeterminado de 20. El servidor es la fuente de verdad para aceptar
o vencer la oferta.

Con PostgreSQL, las ofertas, candidatos, destinatario actual y vencimiento se
guardan en `ofertas_asignacion`. El servicio recupera ofertas activas al iniciar,
y la asignación del viaje y la aceptación se confirman en una sola transacción.
Sin `DATABASE_URL`, se usa el adaptador en memoria, cuyas ofertas pendientes no
se restauran después de reiniciar el proceso.

La oferta presenta la tarifa estimada calculada por el servidor y el nombre del
pasajero. Al aceptar, el viaje incluye el nombre del chofer y los datos del
vehículo; el monto final se fija al completar el recorrido según la distancia y
el tiempo reales. Durante el viaje se comparte la ubicación del chofer y el
punto de recogida elegido por el pasajero; la ubicación actual del pasajero no
se transmite ni se guarda.
