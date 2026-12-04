const {
  validarUuid,
  ESTADOS,
  ESTADOS_VIAJE_ACTIVO
} = require('../../../dominio/entidades/viaje');
const { esChofer, esPasajero } = require('../../../dominio/actores');
const {
  DependenciaNoDisponible,
  OperacionNoPermitida
} = require('../../../dominio/errores/errores');
const { CotizarViaje } = require('../../../../../tarifas/src/cotizar-viaje');
const {
  validarClaveIdempotencia,
  validarSolicitudViaje,
  validarCancelacion,
  validarActualizacionEstado,
  validarRespuestaOferta
} = require('../validadores/viajes');
const { logger } = require('../../../../../../observabilidad/logger-json');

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
    currency: viaje.moneda || 'ARS',
    ...(Number.isFinite(viaje.distanceKm ?? viaje.distanciaEstimadaKm)
      ? { distanceKm: viaje.distanceKm ?? viaje.distanciaEstimadaKm }
      : {}),
    ...(Number.isFinite(viaje.estimatedMinutes ?? viaje.duracionEstimadaMinutos)
      ? { estimatedMinutes: viaje.estimatedMinutes ?? viaje.duracionEstimadaMinutos }
      : {}),
    ...(viaje.routeGeometry ? { routeGeometry: viaje.routeGeometry } : {})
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
    viaje.conductorId && !ESTADOS_TERMINALES.has(viaje.estado) &&
      typeof repositorioFlota?.buscarVehiculo === 'function'
      ? repositorioFlota.buscarVehiculo(viaje.conductorId)
      : null,
    viaje.estado === ESTADOS.FINALIZADO && viaje.montoFinal == null
      ? cobroSimulado?.buscarPorViaje(viaje.identificador)
      : null
  ]);
  if (viaje.montoEstimado == null) {
    const estimacion = await cotizador.ejecutar({
      origin: { latitude: viaje.origen.latitud, longitude: viaje.origen.longitud },
      destination: { latitude: viaje.destino.latitud, longitude: viaje.destino.longitud }
    });
    contrato.estimatedAmount = estimacion.amount;
    contrato.distanceKm = estimacion.distanceKm;
    contrato.estimatedMinutes = estimacion.estimatedMinutes;
    contrato.routeGeometry = estimacion.routeGeometry;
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
  ESTADOS.CANCELADO_OPERADOR,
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
  politicaCancelaciones,
  cotizador
} = {}) {
  const dependenciasContrato = {
    repositorioFlota,
    repositorioIdentidad,
    cobroSimulado,
    cotizador
  };
  const serializar = (viaje) => aContrato(viaje, dependenciasContrato);

  async function procesarRespuestaOferta(req, aceptar) {
    const parametros = extraerParamsEjecucion(req);
    if (!esChofer(req.actor)) {
      throw new OperacionNoPermitida('Solo un conductor puede responder a una oferta');
    }

    if (!gestorOfertas) {
      if (aceptar) {
        return serializar(await casosUso.aceptarAsignacion.ejecutar(parametros));
      }
      throw new DependenciaNoDisponible('El despacho por ofertas no está disponible');
    }

    return gestorOfertas.responder({
      identificadorViaje: parametros.identificadorViaje,
      conductorId: req.actor.identificador,
      aceptar,
      claveIdempotencia: parametros.claveIdempotencia,
      idCorrelacion: parametros.idCorrelacion,
      asignarConductor: aceptar
        ? async () => serializar(await casosUso.aceptarAsignacion.ejecutar({
          ...parametros,
          requiereOferta: true
        }))
        : undefined
    });
  }
  return {
    politicaCancelaciones: async (req, res) => {
      if (!politicaCancelaciones) {
        throw new DependenciaNoDisponible('La política de cancelaciones no está disponible');
      }
      return res.status(200).json({
        passengerPenaltyAtDriverArrived: politicaCancelaciones.penalidadPasajeroAlLlegarArs,
        maxCancellations: politicaCancelaciones.limiteCancelaciones,
        periodDays: politicaCancelaciones.periodoCancelacionesMs / (24 * 60 * 60 * 1000),
        blockHours: politicaCancelaciones.bloqueoCancelacionesMs / (60 * 60 * 1000)
      });
    },

    penalidadesPasajero: async (req, res) => {
      if (!esPasajero(req.actor)) {
        throw new OperacionNoPermitida('Solo el pasajero autenticado puede consultar sus penalidades');
      }
      if (typeof repositorioViajes?.listarPenalidadesPasajero !== 'function') {
        throw new DependenciaNoDisponible('La consulta de penalidades no está disponible');
      }
      return res.status(200).json(
        await repositorioViajes.listarPenalidadesPasajero(req.actor.identificador)
      );
    },

    pagarPenalidad: async (req, res) => {
      if (!esPasajero(req.actor)) {
        throw new OperacionNoPermitida('Solo el pasajero puede registrar el pago de una penalidad');
      }
      validarUuid(req.params.tripId, 'tripId');
      if (typeof repositorioViajes?.pagarPenalidad !== 'function') {
        throw new DependenciaNoDisponible('El pago simulado de penalidades no está disponible');
      }
      const penalidad = await repositorioViajes.pagarPenalidad({
        identificadorViaje: req.params.tripId,
        pasajeroId: req.actor.identificador
      });
      return res.status(200).json(penalidad);
    },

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
        quoteId: req.body.quoteId ?? null,
        claveIdempotencia: req.get('idempotency-key'),
        idCorrelacion: req.idCorrelacion
      });
      const esProgramadoAFuturo = viaje.fechaProgramada &&
        Date.parse(viaje.fechaProgramada) > Date.now();
      if (gestorOfertas && !esProgramadoAFuturo) {
        const actual = await repositorioViajes.buscarPorId(viaje.identificador);
        const ofertaActiva = await gestorOfertas.tieneOfertaActiva(viaje.identificador);
        if ([ESTADOS.SOLICITADO, ESTADOS.DESPACHANDO].includes(actual?.estado) &&
            !ofertaActiva) {
          let candidatos;
          if (repositorioFlota?.buscarCercanos) {
            const cercanos = await repositorioFlota.buscarCercanos({
              latitude: viaje.origen.latitud,
              longitude: viaje.origen.longitud,
              radiusMeters: 5000
            });
            const ofertados = new Set(await gestorOfertas.conductoresConOfertaActiva());
            candidatos = [];
            for (const conductor of cercanos) {
              const conductorId = conductor.driverId || conductor.id;
              if (!conductorId || ofertados.has(conductorId)) continue;
              const historial = await repositorioViajes.buscarHistorialConductor(conductorId);
              if (historial.some((item) => ESTADOS_VIAJE_ACTIVO.includes(item.estado))) continue;
              candidatos.push({
                id: conductorId,
                distanceMeters: conductor.distanceMeters
              });
            }
          }
          await gestorOfertas.iniciar({
            identificadorViaje: viaje.identificador,
            candidatos
          });
        }
      }
      const viajeActual = await repositorioViajes.buscarPorId(viaje.identificador);
      return res.status(201).json(await serializar(viajeActual || viaje));
    },

    listarOfertas: async (req, res) => {
      if (!esChofer(req.actor)) {
        throw new OperacionNoPermitida('Solo un conductor puede consultar sus ofertas');
      }
      if (!gestorOfertas) {
        throw new DependenciaNoDisponible('El despacho por ofertas no está disponible');
      }
      return res.status(200).json(
        await gestorOfertas.listarParaConductor(req.actor.identificador)
      );
    },

    ofertaActualConductor: async (req, res) => {
      if (!esChofer(req.actor)) {
        throw new OperacionNoPermitida('Solo un chofer puede consultar sus ofertas');
      }
      const ofertas = gestorOfertas
        ? await gestorOfertas.listarParaConductor(req.actor.identificador)
        : [];
      const ofertasConViaje = (await Promise.all(ofertas.map(async (oferta) => {
        const viaje = await repositorioViajes.buscarPorId(oferta.tripId);
        if (viaje?.estado !== ESTADOS.DESPACHANDO) return null;
        return {
          offer: {
            driverId: req.actor.identificador,
            expiresAt: oferta.expiresAt,
            ttlSeconds: oferta.ttlSeconds,
            distanceMeters: oferta.distanceMeters
          },
          trip: await serializar(viaje)
        };
      }))).filter(Boolean);
      if (ofertasConViaje.length) {
        return res.status(200).json({ ...ofertasConViaje[0], offers: ofertasConViaje });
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
      validarRespuestaOferta(req.body);
      const respuesta = await procesarRespuestaOferta(req, req.body.accept);
      if (req.body.accept) return res.status(200).json(respuesta);
      return res.status(200).json({
        tripId: respuesta.tripId,
        status: respuesta.status
      });
    },

    responderOfertaActual: async (req, res) => {
      validarRespuestaOferta(req.body);
      const respuesta = await procesarRespuestaOferta(req, req.body.accept);
      return res.status(200).json({
        offer: null,
        trip: req.body.accept ? (respuesta.trip || respuesta) : null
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
          logger.error('trip.followup.update.failed', error, {
            tripId: req.params.tripId
          });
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
      await gestorOfertas?.cancelar(req.params.tripId);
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
      const respuesta = await procesarRespuestaOferta(req, true);
      return res.status(200).json(respuesta);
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

module.exports = { crearControladorViajes };
