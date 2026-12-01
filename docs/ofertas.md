# Ofertas de asignación

Cada oferta expira en el servidor aunque el cliente del conductor se desconecte.
El vencimiento consulta al siguiente candidato y, cuando no quedan candidatos,
deja el viaje en `NO_DRIVERS_AVAILABLE`.

Al solicitar un viaje, se consultan los conductores habilitados y disponibles
que no tengan otro viaje activo ni una oferta pendiente. Las ofertas se envían
de a una y el chofer puede aceptarlas o rechazarlas desde su panel; no necesita
el ID del viaje. El panel consulta su oferta actual en
`GET /api/v1/viajes/ofertas/actual` y responde en
`POST /api/v1/viajes/:tripId/oferta` con `{"accept": true}` o
`{"accept": false}`.

La oferta muestra la tarifa estimada calculada en el servidor y el nombre
completo del pasajero. Al aceptar, el contrato de viaje también incluye el
nombre del chofer y los datos del vehículo; el monto final se fija al completar
el recorrido según la distancia y el tiempo reales.

La ubicación en vivo que se comparte durante el viaje es la del chofer. El
chofer ve el punto de recogida elegido por el pasajero, pero la ubicación actual
del pasajero no se transmite ni se guarda.

El plazo se configura con `OFFER_TTL_SECONDS`, que acepta valores enteros de
15 a 30 segundos. El valor predeterminado es 20 segundos. Los valores fuera del
rango se rechazan al crear el gestor de ofertas. El panel del chofer muestra
los segundos restantes y una barra de progreso; el servidor sigue siendo la
fuente de verdad para aceptar o vencer la oferta.

El gestor de ofertas mantiene las ofertas activas en memoria del proceso; si
se reinicia el servidor, las ofertas pendientes no se restauran.
