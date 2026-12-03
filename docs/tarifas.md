Las cotizaciones se calculan en el servidor con OSRM (`ROUTING_API_URL`, que
por defecto usa `https://router.project-osrm.org`). El servidor usa la distancia
y duración de la ruta vial devuelta por OSRM para calcular el monto y entrega
esa misma geometría para mostrarla en el mapa. El tiempo es una estimación del
proveedor y no contempla tráfico en vivo.

La cotización y el cobro final se calculan exclusivamente en el servidor con
la misma función `calcularTarifa`. El cliente nunca envía ni determina el
monto: al finalizar, el servicio aplica esa función a las métricas GPS
acumuladas durante el viaje cuando están disponibles. Si no hay mediciones
GPS, usa la distancia y duración de la ruta estimada que quedaron guardadas
con el viaje.

La cotización vence a los 5 minutos y se puede confirmar una sola vez. Si
vence, hay que calcular una nueva estimación.

Parámetros actuales:

- Tarifa base: 500 ARS.
- Valor por kilómetro: 200 ARS.
- Valor por minuto: 30 ARS.
- Distancia máxima: 100 km.

El monto final puede diferir de la estimación cuando hay mediciones GPS del
recorrido. La distancia cero cobra la tarifa base, y cualquier distancia
superior a 100 km se rechaza.
