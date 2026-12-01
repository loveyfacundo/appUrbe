const {
  validarUuid,
  ESTADOS,
  ESTADOS_VIAJE_ACTIVO
} = require('../../../dominio/entidades/viaje');
const { esChofer } = require('../../../dominio/actores');
const { OperacionNoPermitida, ConflictoDeEstado } = require('../../../dominio/errores/errores');
const { CotizarViaje } = require('../../../../../tarifas/src/cotizar-viaje');
const {
  validarClaveIdempotencia,
  validarSolicitudViaje,
  validarCancelacion,
  validarActualizacionEstado,
  validarRespuestaOferta
} = require('../validadores/viajes');

function aContratoBase(viaje) {
  const contrato = {
    id: viaje.identificador,
    passengerId: viaje.pasajeroId,
    driverId: viaje.conductorId,
    origin: {
      latitude: viaje.origen.latitud,
      longitude: viaje.origen.longitud,
      address: viaje.origen.direccion
    },
    destination: {
      latitude: viaje.destino.latitud,
      longitude: viaje.destino.longitud,
      address: viaje.destino.direccion
    },
    status: viaje.estado,
    scheduledAt: viaje.fechaProgramada,
    createdAt: viaje.creadoEn,
    updatedAt: viaje.actualizadoEn,
    estimatedAmount: viaje.montoEstimado ?? null,
    finalAmount: viaje.montoFinal ?? null,
    currency: viaje.moneda || 'ARS'
  };
  if (viaje.cancelacion) {
    contrato.cancellation = {
      actorType: viaje.cancelacion.actorTipo,
      previousStatus: viaje.cancelacion.estadoAnterior,
      penaltyAmount: viaje.cancelacion.penalidadArs,
      currency: viaje.cancelacion.moneda,
      reason: viaje.cancelacion.motivo,
      occurredAt: viaje.cancelacion.ocurridoEn
    };
    if (viaje.cancelacion.actorId) {
      contrato.cancellation.actorId = viaje.cancelacion.actorId;
    }
  }
  return contrato;
}

async function aContrato(viaje, {
  repositorioFlota,
  repositorioIdentidad,
  cobroSimulado,
  cotizador = new CotizarViaje()
} = {}) {
  if (!viaje) return null;
  const contrato = aContratoBase(viaje);
  const [passengerName, driverName, vehicle, pago] = await Promise.all([
    repositorioIdentidad?.buscarNombrePorId(viaje.pasajeroId),
    viaje.conductorId
      ? repositorioIdentidad?.buscarNombrePorId(viaje.conductorId)
      : null,
    viaje.conductorId && !ESTADOS_TERMINALES.has(viaje.estado)
      ? repositorioFlota?.buscarVehiculo(viaje.conductorId)
      : null,
    viaje.estado === ESTADOS.FINALIZADO && viaje.montoFinal == null
      ? cobroSimulado?.buscarPorViaje(viaje.identificador)
      : null
  ]);
  if (viaje.montoEstimado == null) {
    const estimacion = cotizador.ejecutar({
      origin: { latitude: viaje.origen.latitud, longitude: viaje.origen.longitud },
      destination: { latitude: viaje.destino.latitud, longitude: viaje.destino.longitud }
    });
    contrato.estimatedAmount = estimacion.amount;
  }
  if (viaje.montoFinal == null && pago?.status === 'CAPTURED') {
    contrato.finalAmount = pago.amount;
  }
  contrato.currency = viaje.moneda || pago?.currency || 'ARS';
  contrato.passengerName = passengerName;
  contrato.driverName = driverName;
  contrato.vehicle = vehicle ? {
    plate: vehicle.plate,
    brand: vehicle.brand,
    model: vehicle.model,
    year: vehicle.year
  } : null;
  return contrato;
}

function extraerParamsEjecucion(req) {
  validarUuid(req.params.tripId, 'tripId');
  validarClaveIdempotencia(req.get('idempotency-key'));
  return {
    identificadorViaje: req.params.tripId,
    actor: req.actor,
    claveIdempotencia: req.get('idempotency-key'),
    idCorrelacion: req.idCorrelacion
  };
}

const ESTADOS_TERMINALES = new Set([
  ESTADOS.FINALIZADO,
  ESTADOS.CANCELADO,
  ESTADOS.CANCELADO_PASAJERO,
  ESTADOS.CANCELADO_CHOFER,
  ESTADOS.SIN_CONDUCTOR
]);

function formatearEventoSse(tipo, identificador, datos) {
  return `id: ${identificador}\nevent: ${tipo}\ndata: ${JSON.stringify(datos)}\n\n`;
}

function crearControladorViajes(casosUso, {
  intervaloSeguimientoMs = 1000,
  gestorOfertas,
  repositorioFlota,
  repositorioViajes,
  repositorioIdentidad,
  cobroSimulado,
  cotizador
} = {}) {
  const dependenciasContrato = {
    repositorioFlota,
    repositorioIdentidad,
    cobroSimulado,
    cotizador
  };
  const serializar = (viaje) => aContrato(viaje, dependenciasContrato);
  const serializarDesdeJson = (viaje) => aContratoDesdeJson(viaje, dependenciasContrato);
  return {
    solicitar: async (req, res) => {
      validarClaveIdempotencia(req.get('idempotency-key'));
      validarSolicitudViaje(req.body);
      const viaje = await casosUso.solicitar.ejecutar({
        pasajeroId: req.actor.identificador,
        origen: {
          latitud: req.body.origin.latitude,
          longitud: req.body.origin.longitude,
          direccion: req.body.origin.address
        },
        destino: {
          latitud: req.body.destination.latitude,
          longitud: req.body.destination.longitude,
          direccion: req.body.destination.address
        },
        fechaProgramada: req.body.scheduledAt ?? null,
        claveIdempotencia: req.get('idempotency-key'),
        idCorrelacion: req.idCorrelacion
      });
      const actual = await repositorioViajes.buscarPorId(viaje.identificador);
      if (gestorOfertas && [ESTADOS.SOLICITADO, ESTADOS.DESPACHANDO].includes(actual?.estado) &&
          !gestorOfertas.tieneOferta(viaje.identificador)) {
        const disponibles = await repositorioFlota.listarDisponibles();
        const ofertados = new Set(gestorOfertas.conductoresConOfertaActiva());
        const candidatos = [];
        for (const conductor of disponibles) {
          if (ofertados.has(conductor.id)) continue;
          const historial = await repositorioViajes.buscarHistorialConductor(conductor.id);
          const ocupado = historial.some((item) => ESTADOS_VIAJE_ACTIVO.includes(item.estado));
          if (!ocupado) candidatos.push({ id: conductor.id });
        }
        await gestorOfertas.iniciar({
          identificadorViaje: viaje.identificador,
          candidatos
        });
      }
      const viajeActual = await repositorioViajes.buscarPorId(viaje.identificador);
      return res.status(201).json(await serializar(viajeActual || viaje));
    },

    ofertaActualConductor: async (req, res) => {
      if (!esChofer(req.actor)) throw new OperacionNoPermitida('Solo un chofer puede consultar sus ofertas');
      const oferta = gestorOfertas?.ofertaParaConductor(req.actor.identificador) || null;
      if (oferta) {
        const viaje = await repositorioViajes.buscarPorId(oferta.tripId);
        if (viaje?.estado === ESTADOS.DESPACHANDO) {
          return res.status(200).json({ offer: oferta.offer, trip: await serializar(viaje) });
        }
      }
      const historial = await repositorioViajes.buscarHistorialConductor(req.actor.identificador);
      const viajeActivo = historial
        .filter((viaje) => ESTADOS_VIAJE_ACTIVO.includes(viaje.estado))
        .sort((a, b) => Date.parse(b.actualizadoEn) - Date.parse(a.actualizadoEn))[0] || null;
      return res.status(200).json({
        offer: null,
        trip: viajeActivo ? await serializar(viajeActivo) : null
      });
    },

    responderOferta: async (req, res) => {
      validarUuid(req.params.tripId, 'tripId');
      validarRespuestaOferta(req.body);
      if (!esChofer(req.actor)) throw new OperacionNoPermitida('Solo un chofer puede responder ofertas');
      if (!gestorOfertas) throw new ConflictoDeEstado('Las ofertas no están disponibles');
      const resultado = await gestorOfertas.responder({
        identificadorViaje: req.params.tripId,
        conductorId: req.actor.identificador,
        aceptar: req.body.accept,
        idCorrelacion: req.idCorrelacion
      });
      if (!req.body.accept) {
        const viaje = await repositorioViajes.buscarPorId(resultado.tripId);
        return res.status(200).json({
          offer: null,
          trip: viaje ? await serializar(viaje) : null
        });
      }
      const viaje = resultado.trip
        ? null
        : await repositorioViajes.buscarPorId(resultado.tripId);
      return res.status(200).json({
        offer: resultado.offer,
        trip: resultado.trip
          ? await serializarDesdeJson(resultado.trip)
          : viaje ? await serializar(viaje) : null
      });
    },

    obtener: async (req, res) => {
      validarUuid(req.params.tripId, 'tripId');
      const viaje = await casosUso.obtener.ejecutar({
        identificadorViaje: req.params.tripId,
        actor: req.actor
      });
      return res.status(200).json(await serializar(viaje));
    },

    ubicacionChofer: async (req, res) => {
      validarUuid(req.params.tripId, 'tripId');
      const seguimiento = await casosUso.consultarSeguimiento.consultarUbicacion({
        identificadorViaje: req.params.tripId,
        actor: req.actor
      });
      return res.status(200).json(seguimiento);
    },

    seguimientoConductor: async (req, res) => {
      validarUuid(req.params.tripId, 'tripId');
      const viaje = await casosUso.consultarSeguimiento.consultarSeguimiento({
        identificadorViaje: req.params.tripId,
        actor: req.actor
      });
      return res.status(200).json(await serializar(viaje));
    },

    eventosSeguimiento: async (req, res) => {
      validarUuid(req.params.tripId, 'tripId');
      const consultarInstantanea = () => casosUso.consultarSeguimiento.obtenerInstantanea({
        identificadorViaje: req.params.tripId,
        actor: req.actor
      });
      const inicial = await consultarInstantanea();
      res.status(200).set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.flushHeaders();
      let numeroEvento = 1;
      let ultimaInstantanea = JSON.stringify(inicial);
      res.write(`retry: 1000\n${formatearEventoSse('snapshot', numeroEvento, inicial)}`);

      if (ESTADOS_TERMINALES.has(inicial.status)) {
        return res.end();
      }

      let consultando = false;
      const temporizador = setInterval(async () => {
        if (consultando || res.writableNeedDrain || res.writableEnded) return;
        consultando = true;
        try {
          const actual = await consultarInstantanea();
          const serializada = JSON.stringify(actual);
          if (serializada !== ultimaInstantanea) {
            ultimaInstantanea = serializada;
            numeroEvento += 1;
            res.write(formatearEventoSse('update', numeroEvento, actual));
            if (ESTADOS_TERMINALES.has(actual.status)) {
              clearInterval(temporizador);
              res.end();
            }
          }
        } catch (error) {
          console.error('No se pudo actualizar el seguimiento SSE', error);
          clearInterval(temporizador);
          if (!res.writableEnded) {
            res.write(formatearEventoSse('error', numeroEvento + 1, {
              message: 'El seguimiento dejó de estar disponible'
            }));
            res.end();
          }
        } finally {
          consultando = false;
        }
      }, intervaloSeguimientoMs);
      res.on('close', () => clearInterval(temporizador));
    },

    cancelar: async (req, res) => {
      validarCancelacion(req.body);
      const viaje = await casosUso.cancelar.ejecutar({
        ...extraerParamsEjecucion(req),
        motivo: req.body.reason
      });
      gestorOfertas?.cancelar(req.params.tripId);
      return res.status(200).json(await serializar(viaje));
    },

    actualizarEstado: async (req, res) => {
      validarActualizacionEstado(req.body);
      const viaje = await casosUso.actualizarEstado.ejecutar({
        ...extraerParamsEjecucion(req),
        estado: req.body.status,
        distanciaRealKm: req.body.distanceKm,
        tiempoRealMin: req.body.durationMinutes
      });
      return res.status(200).json(await serializar(viaje));
    },

    aceptarAsignacion: async (req, res) => {
      if (gestorOfertas?.tieneOferta(req.params.tripId)) {
        throw new ConflictoDeEstado('Responda la oferta desde el panel de chofer');
      }
      const viaje = await casosUso.aceptarAsignacion.ejecutar(extraerParamsEjecucion(req));
      gestorOfertas?.cancelar(req.params.tripId);
      return res.status(200).json(await serializar(viaje));
    },

    historialPasajero: async (req, res) => {
      const viajes = await casosUso.consultarHistorial.ejecutar({
        actor: req.actor,
        filtro: 'pasajero'
      });
      return res.status(200).json(await Promise.all(viajes.map(serializar)));
    },

    historialConductor: async (req, res) => {
      const viajes = await casosUso.consultarHistorial.ejecutar({
        actor: req.actor,
        filtro: 'conductor'
      });
      return res.status(200).json(await Promise.all(viajes.map(serializar)));
    },

    viajesEnCurso: async (req, res) => {
      const viajes = await casosUso.consultarViajesEnCurso.ejecutar({
        actor: req.actor
      });
      return res.status(200).json(await Promise.all(viajes.map(serializar)));
    }
  };
}

function aContratoDesdeJson(viaje, dependencias) {
  return aContrato({
    identificador: viaje.identificador,
    pasajeroId: viaje.pasajeroId,
    conductorId: viaje.conductorId,
    origen: viaje.origen,
    destino: viaje.destino,
    fechaProgramada: viaje.fechaProgramada,
    estado: viaje.estado,
    creadoEn: viaje.creadoEn,
    actualizadoEn: viaje.actualizadoEn,
    cancelacion: viaje.cancelacion,
    montoEstimado: viaje.montoEstimado ?? null,
    montoFinal: viaje.montoFinal ?? null,
    moneda: viaje.moneda || 'ARS'
  }, dependencias);
}

module.exports = { crearControladorViajes };
