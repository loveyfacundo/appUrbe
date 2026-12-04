const {
  ErrorDeValidacion,
  OperacionNoPermitida,
  RecursoNoEncontrado
} = require('../errores/errores');
const { ESTADOS } = require('../entidades/viaje');
const { esChofer } = require('../actores');
const {
  validarClaveYCorrelacion,
  verificarIdempotencia,
  metadataIdempotenciaOutbox,
  publicarYGuardar
} = require('./idempotencia-helper');
const { calcularTarifa } = require('../../../../tarifas/src/calcular-tarifa');
const { CotizarViaje } = require('../../../../tarifas/src/cotizar-viaje');

const ESTADOS_OPERATIVOS = new Set([
  ESTADOS.EN_CAMINO,
  ESTADOS.EN_ORIGEN,
  ESTADOS.EN_CURSO,
  ESTADOS.FINALIZADO
]);

function crearEventoEstado(publicador, estado, identificadorViaje, actorId, idCorrelacion) {
  if (estado !== ESTADOS.EN_CURSO && estado !== ESTADOS.FINALIZADO) return undefined;
  const tipoEvento = estado === ESTADOS.FINALIZADO ? 'TripCompleted' : 'TripStarted';
  return publicador.crearEvento(tipoEvento, {
    tripId: identificadorViaje,
    driverId: actorId,
    status: estado
  }, { idCorrelacion });
}

function actualizarFechasEvento(evento, estado, viaje) {
  if (!evento) return;
  evento.payload.status = viaje.estado;
  if (estado === ESTADOS.EN_CURSO) evento.payload.startedAt = viaje.actualizadoEn;
  if (estado === ESTADOS.FINALIZADO) evento.payload.completedAt = viaje.actualizadoEn;
}

class ActualizarEstadoViaje {
  constructor({ repositorio, publicador, idempotencia, bloqueador, cobroSimulado, cotizador = new CotizarViaje() }) {
    this.repositorio = repositorio;
    this.publicador = publicador;
    this.idempotencia = idempotencia;
    this.bloqueador = bloqueador;
    this.cobroSimulado = cobroSimulado;
    this.cotizador = cotizador;
  }

  async ejecutar({
    identificadorViaje,
    actor,
    estado,
    claveIdempotencia,
    idCorrelacion,
    distanciaRealKm,
    tiempoRealMin
  }) {
    if (!ESTADOS_OPERATIVOS.has(estado)) {
      throw new ErrorDeValidacion('estado no es una transición operativa válida');
    }
    if (!esChofer(actor)) {
      throw new OperacionNoPermitida('Solo el conductor asignado puede actualizar el estado');
    }
    validarClaveYCorrelacion(claveIdempotencia, idCorrelacion);

    const clave = `${actor.identificador}:${claveIdempotencia}`;
    const huella = JSON.stringify({
      identificadorViaje,
      estado,
      distanciaRealKm,
      tiempoRealMin
    });

    return this.bloqueador.ejecutar(`viaje:${identificadorViaje}`, async () => {
      const idempotente = await verificarIdempotencia(this.idempotencia, clave, huella);
      if (idempotente.procesado) {
        if (estado === ESTADOS.FINALIZADO) {
          await this._asegurarCobro({
            viaje: idempotente.respuesta,
            clave,
            distanciaRealKm,
            tiempoRealMin,
            tarifa: this._tarifaFija(idempotente.respuesta)
          });
        }
        return idempotente.respuesta;
      }

      const evento = crearEventoEstado(this.publicador, estado, identificadorViaje, actor.identificador, idCorrelacion);
      let tarifaFinal;
      if (estado === ESTADOS.FINALIZADO) {
        const viajeAntesDeFinalizar = await this.repositorio.buscarPorId(identificadorViaje);
        if (!viajeAntesDeFinalizar) throw new RecursoNoEncontrado();
        tarifaFinal = this._tarifaFija(viajeAntesDeFinalizar) ||
          await this._calcularTarifa({
            viaje: viajeAntesDeFinalizar,
            distanciaRealKm,
            tiempoRealMin
          });
        if (evento) {
          evento.payload.finalAmount = tarifaFinal.amount;
          evento.payload.currency = tarifaFinal.currency;
        }
      }
      const viaje = await this.repositorio.actualizarEstadoOperativo({
        identificadorViaje,
        actorId: actor.identificador,
        estado,
        montoFinal: tarifaFinal?.amount,
        moneda: tarifaFinal?.currency,
        evento: this.repositorio.persisteOutbox ? evento : undefined,
        idempotencia: metadataIdempotenciaOutbox(this.repositorio, this.idempotencia, clave, huella)
      });

      actualizarFechasEvento(evento, estado, viaje);
      if (estado === ESTADOS.FINALIZADO) {
        await this._asegurarCobro({
          viaje,
          clave,
          tarifa: tarifaFinal
        });
      }

      return publicarYGuardar({
        repositorio: this.repositorio,
        publicador: this.publicador,
        idempotencia: this.idempotencia,
        evento,
        clave,
        huella,
        respuesta: viaje.toJSON()
      });
    });
  }

  _tarifaFija(viaje) {
    const monto = viaje.montoFinal ?? viaje.montoEstimado;
    return monto != null ? { amount: monto, currency: viaje.moneda || 'ARS' } : null;
  }

  async _calcularTarifa({ viaje, distanciaRealKm, tiempoRealMin }) {
    let distanciaKm = distanciaRealKm ?? viaje.distanciaEstimadaKm;
    let tiempoMinutos = tiempoRealMin ?? viaje.duracionEstimadaMinutos;
    if (distanciaKm == null || tiempoMinutos == null) {
      const estimacion = await this.cotizador.ejecutar({
        origin: { latitude: viaje.origen.latitud, longitude: viaje.origen.longitud },
        destination: { latitude: viaje.destino.latitud, longitude: viaje.destino.longitud }
      });
      distanciaKm ??= estimacion.distanceKm;
      tiempoMinutos ??= estimacion.estimatedMinutes;
    }
    return calcularTarifa({
      distanciaKm,
      tiempoMinutos
    });
  }

  async _asegurarCobro({ viaje, clave, distanciaRealKm, tiempoRealMin, tarifa }) {
    const importe = tarifa || await this._calcularTarifa({
      viaje,
      distanciaRealKm,
      tiempoRealMin
    });
    if (this.cobroSimulado) {
      await this.cobroSimulado.capturar({
        tripId: viaje.identificador,
        passengerId: viaje.pasajeroId,
        amount: importe.amount,
        currency: importe.currency,
        claveIdempotencia: `${clave}:payment`
      });
    }
    return importe;
  }
}

module.exports = { ActualizarEstadoViaje };
