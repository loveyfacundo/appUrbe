const crypto = require('node:crypto');
const { Viaje } = require('../entidades/viaje');
const { CotizarViaje } = require('../../../../tarifas/src/cotizar-viaje');
const {
  validarClaveYCorrelacion,
  verificarIdempotencia,
  metadataIdempotenciaOutbox,
  publicarYGuardar
} = require('./idempotencia-helper');

class SolicitarViaje {
  constructor({ repositorio, idempotencia, publicador, cotizador = new CotizarViaje() }) {
    this.repositorio = repositorio;
    this.idempotencia = idempotencia;
    this.publicador = publicador;
    this.cotizador = cotizador;
  }

  async ejecutar({
    pasajeroId,
    origen,
    destino,
    fechaProgramada = null,
    quoteId = null,
    claveIdempotencia,
    idCorrelacion
  }) {
    validarClaveYCorrelacion(claveIdempotencia, idCorrelacion);
    const datos = { pasajeroId, origen, destino, fechaProgramada };
    const clave = `${pasajeroId}:${claveIdempotencia}`;
    const huellaActual = JSON.stringify({ ...datos, quoteId });

    const idempotente = await verificarIdempotencia(this.idempotencia, clave, huellaActual);
    if (idempotente.procesado) return idempotente.respuesta;
    if (this.repositorio.verificarSinBloqueoCancelaciones) {
      await this.repositorio.verificarSinBloqueoCancelaciones(pasajeroId);
    }

    const ubicaciones = {
      origin: { latitude: origen.latitud, longitude: origen.longitud },
      destination: { latitude: destino.latitud, longitude: destino.longitud }
    };
    const cotizacion = quoteId
      ? this.cotizador.obtenerCotizacion(quoteId, ubicaciones)
      : await this.cotizador.ejecutar(ubicaciones);
    const viaje = new Viaje({
      identificador: crypto.randomUUID(),
      ...datos,
      montoEstimado: cotizacion.amount,
      distanciaEstimadaKm: cotizacion.distanceKm,
      duracionEstimadaMinutos: cotizacion.estimatedMinutes,
      routeGeometry: cotizacion.routeGeometry,
      moneda: cotizacion.currency
    });
    const evento = this.publicador.crearEvento('TripRequested', {
      tripId: viaje.identificador,
      passengerId: viaje.pasajeroId,
      origin: { latitude: viaje.origen.latitud, longitude: viaje.origen.longitud, address: viaje.origen.direccion },
      destination: { latitude: viaje.destino.latitud, longitude: viaje.destino.longitud, address: viaje.destino.direccion },
      estimatedAmount: viaje.montoEstimado,
      currency: viaje.moneda
    }, { idCorrelacion });

    await this.repositorio.guardar(
      viaje,
      this.repositorio.persisteOutbox ? evento : undefined,
      metadataIdempotenciaOutbox(this.repositorio, this.idempotencia, clave, huellaActual)
    );

    const respuesta = {
      ...viaje.toJSON(),
      distanceKm: cotizacion.distanceKm,
      estimatedMinutes: cotizacion.estimatedMinutes,
      routeGeometry: cotizacion.routeGeometry
    };
    return publicarYGuardar({
      repositorio: this.repositorio,
      publicador: this.publicador,
      idempotencia: this.idempotencia,
      evento,
      clave,
      huella: huellaActual,
      respuesta
    });
  }
}

module.exports = { SolicitarViaje };
