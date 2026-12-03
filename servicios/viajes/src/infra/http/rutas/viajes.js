const express = require('express');
const { crearControladorViajes } = require('../controladores/viajes');

function crearRutasViajes({
  casosUso,
  autenticar,
  limitarOperaciones,
  intervaloSeguimientoMs = 1000,
  gestorOfertas,
  repositorioFlota,
  repositorioViajes,
  repositorioIdentidad,
  cobroSimulado,
  politicaCancelaciones,
  cotizador
}) {
  const router = express.Router();
  const controlador = crearControladorViajes(casosUso, {
    intervaloSeguimientoMs,
    gestorOfertas,
    repositorioFlota,
    repositorioViajes,
    repositorioIdentidad,
    cobroSimulado,
    politicaCancelaciones,
    cotizador
  });
  router.use(autenticar);
  if (limitarOperaciones) router.use(limitarOperaciones);
  router.get('/politica-cancelaciones', controlador.politicaCancelaciones);
  router.get('/penalidades', controlador.penalidadesPasajero);
  router.post('/penalidades/:tripId/pago', controlador.pagarPenalidad);
  router.get('/historial/pasajero', controlador.historialPasajero);
  router.get('/historial/conductor', controlador.historialConductor);
  router.get('/operador/en-curso', controlador.viajesEnCurso);
  router.get('/ofertas/actual', controlador.ofertaActualConductor);
  router.get('/ofertas', controlador.listarOfertas);
  router.post('/', controlador.solicitar);
  router.post('/:tripId/oferta', controlador.responderOfertaActual);
  router.post('/:tripId/ofertas/respuesta', controlador.responderOferta);
  router.get('/:tripId/ubicacion', controlador.ubicacionChofer);
  router.get('/:tripId/seguimiento/eventos', controlador.eventosSeguimiento);
  router.get('/:tripId/seguimiento', controlador.seguimientoConductor);
  router.get('/:tripId', controlador.obtener);
  router.post('/:tripId/cancelacion', controlador.cancelar);
  router.post('/:tripId/asignacion', controlador.aceptarAsignacion);
  router.patch('/:tripId/estado', controlador.actualizarEstado);
  return router;
}

module.exports = { crearRutasViajes };
