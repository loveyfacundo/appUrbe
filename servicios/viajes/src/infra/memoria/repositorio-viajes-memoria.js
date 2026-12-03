const { RepositorioViajes } = require('../../dominio/puertos/repositorio-viajes');
const {
  RecursoNoEncontrado,
  OperacionNoPermitida,
  ConflictoDeEstado
} = require('../../dominio/errores/errores');
const {
  ESTADOS,
  ESTADOS_VIAJE_ACTIVO
} = require('../../dominio/entidades/viaje');
const {
  crearPoliticaCancelacionesDesdeEntorno,
  bloqueoEstaActivo
} = require('../../dominio/politica-cancelaciones');

function convertirPenalidad(viaje) {
  const cancelacion = viaje.cancelacion;
  return {
    tripId: viaje.identificador,
    amount: cancelacion.penalidadArs,
    currency: cancelacion.moneda || 'ARS',
    reason: cancelacion.motivo,
    previousStatus: cancelacion.estadoAnterior,
    status: cancelacion.penalidadPagada ? 'PAID' : 'PENDING',
    createdAt: cancelacion.ocurridoEn,
    paidAt: cancelacion.penalidadPagadaEn || null
  };
}

class RepositorioViajesMemoria extends RepositorioViajes {
  constructor({
    politicaCancelaciones = crearPoliticaCancelacionesDesdeEntorno(),
    repositorioOfertas = null
  } = {}) {
    super();
    this.viajes = new Map();
    this.politicaCancelaciones = politicaCancelaciones;
    this.cancelacionesPorUsuario = new Map();
    this.bloqueosCancelacion = new Map();
    this.repositorioOfertas = repositorioOfertas;
  }

  configurarRepositorioOfertas(repositorioOfertas) {
    this.repositorioOfertas = repositorioOfertas;
  }

  async guardar(viaje) {
    if (!this.viajes.has(viaje.identificador)) {
      this.verificarSinBloqueoCancelaciones(viaje.pasajeroId);
    }
    this.viajes.set(viaje.identificador, viaje);
    return viaje;
  }

  async buscarPorId(id) {
    return this.viajes.get(id) || null;
  }

  async iniciarDespacho(identificadorViaje) {
    const viaje = this.viajes.get(identificadorViaje);
    if (!viaje) throw new RecursoNoEncontrado();
    if (viaje.estado === ESTADOS.SOLICITADO) {
      viaje.despachar();
      this.viajes.set(identificadorViaje, viaje);
    }
    return viaje;
  }

  async marcarSinConductor(identificadorViaje) {
    const viaje = this.viajes.get(identificadorViaje);
    if (!viaje) throw new RecursoNoEncontrado();
    if ([ESTADOS.SOLICITADO, ESTADOS.DESPACHANDO].includes(viaje.estado)) {
      if (viaje.estado === ESTADOS.SOLICITADO) viaje.despachar();
      viaje.marcarSinConductor();
      this.viajes.set(identificadorViaje, viaje);
    }
    return viaje;
  }

  async asignarConductor({
    identificadorViaje,
    conductorId,
    requiereOferta = false
  }) {
    this.verificarSinBloqueoCancelaciones(conductorId);
    const viaje = this.viajes.get(identificadorViaje);
    if (!viaje) throw new RecursoNoEncontrado();
    if (requiereOferta) {
      if (!this.repositorioOfertas) {
        throw new ConflictoDeEstado('El conductor no tiene una oferta vigente para este viaje');
      }
      await this.repositorioOfertas.verificarActiva({ identificadorViaje, conductorId });
    }
    const ocupado = [...this.viajes.values()].some((otro) =>
      otro.conductorId === conductorId &&
      ESTADOS_VIAJE_ACTIVO.includes(otro.estado)
    );
    if (ocupado) {
      throw new ConflictoDeEstado('El conductor ya tiene un viaje activo');
    }
    const aceptarOferta = requiereOferta
      ? this.repositorioOfertas.aceptar({ identificadorViaje, conductorId })
      : null;
    viaje.asignar(conductorId);
    this.viajes.set(identificadorViaje, viaje);
    if (aceptarOferta) await aceptarOferta;
    return viaje;
  }

  verificarSinBloqueoCancelaciones(usuarioId) {
    const bloqueadoHasta = this.bloqueosCancelacion.get(usuarioId);
    if (bloqueoEstaActivo(bloqueadoHasta)) {
      throw new ConflictoDeEstado(
        `Usuario bloqueado para nuevas operaciones hasta ${new Date(bloqueadoHasta).toISOString()}`
      );
    }
  }

  async cancelarViaje({
    identificadorViaje,
    actor,
    motivo,
    politicaCancelaciones = this.politicaCancelaciones
  }) {
    const actorId = actor.identificador;
    const viaje = this.viajes.get(identificadorViaje);
    if (!viaje) throw new RecursoNoEncontrado();
    const decision = politicaCancelaciones.resolver({ viaje, actor });
    const ahora = Date.now();
    const bloqueadoHasta = this.bloqueosCancelacion.get(actorId);
    if (decision.cuentaParaLimite && !bloqueoEstaActivo(bloqueadoHasta, ahora)) {
      const cancelaciones = (this.cancelacionesPorUsuario.get(actorId) || [])
        .filter((timestamp) => timestamp > ahora - politicaCancelaciones.periodoCancelacionesMs);
      if (cancelaciones.length >= politicaCancelaciones.limiteCancelaciones) {
        const bloqueadoHasta = ahora + politicaCancelaciones.bloqueoCancelacionesMs;
        this.bloqueosCancelacion.set(actorId, bloqueadoHasta);
        throw new ConflictoDeEstado(
          `Límite de cancelaciones excedido; usuario bloqueado hasta ${new Date(bloqueadoHasta).toISOString()}`
        );
      }
    }
    if (decision.estadoFinal === ESTADOS.CANCELADO_CHOFER) viaje.cancelarPorChofer();
    else if (decision.estadoFinal === ESTADOS.CANCELADO_PASAJERO) viaje.cancelarPorPasajero();
    else viaje.cancelarPorOperador();
    viaje.cancelacion = {
      actorTipo: decision.tipoActor,
      actorId,
      estadoAnterior: decision.estadoAnterior,
      penalidadArs: decision.penalidadArs,
      penalidadPagada: false,
      penalidadPagadaEn: null,
      moneda: 'ARS',
      motivo,
      ocurridoEn: viaje.actualizadoEn
    };
    if (decision.cuentaParaLimite) {
      const cancelaciones = this.cancelacionesPorUsuario.get(actorId) || [];
      cancelaciones.push(ahora);
      this.cancelacionesPorUsuario.set(actorId, cancelaciones);
    }
    this.viajes.set(viaje.identificador, viaje);
    return viaje;
  }

  async listarPenalidadesPasajero(pasajeroId) {
    return [...this.viajes.values()]
      .filter((viaje) =>
        viaje.pasajeroId === pasajeroId &&
        viaje.estado === ESTADOS.CANCELADO_PASAJERO &&
        viaje.cancelacion?.penalidadArs > 0
      )
      .map(convertirPenalidad)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  }

  async pagarPenalidad({ identificadorViaje, pasajeroId }) {
    const viaje = this.viajes.get(identificadorViaje);
    if (!viaje ||
        viaje.pasajeroId !== pasajeroId ||
        viaje.estado !== ESTADOS.CANCELADO_PASAJERO ||
        !viaje.cancelacion ||
        viaje.cancelacion?.penalidadArs <= 0) {
      throw new RecursoNoEncontrado();
    }

    if (!viaje.cancelacion.penalidadPagada) {
      viaje.cancelacion.penalidadPagada = true;
      viaje.cancelacion.penalidadPagadaEn = new Date().toISOString();
    }
    return convertirPenalidad(viaje);
  }

  async actualizarEstadoOperativo({ identificadorViaje, actorId, estado, montoFinal, moneda }) {
    const viaje = await this.buscarPorId(identificadorViaje);
    if (!viaje) throw new RecursoNoEncontrado();
    if (viaje.conductorId !== actorId) {
      throw new OperacionNoPermitida('Solo el conductor asignado puede actualizar el estado');
    }
    if (estado === ESTADOS.EN_CAMINO) viaje.marcarEnCamino(actorId);
    if (estado === ESTADOS.EN_ORIGEN) viaje.llegarAlOrigen(actorId);
    if (estado === ESTADOS.EN_CURSO) viaje.iniciarEnCurso(actorId);
    if (estado === ESTADOS.FINALIZADO) {
      viaje.finalizar(actorId);
      viaje.montoFinal = montoFinal;
      viaje.moneda = moneda;
    }
    return this.guardar(viaje);
  }

  async limpiar() {
    this.viajes.clear();
    this.cancelacionesPorUsuario.clear();
    this.bloqueosCancelacion.clear();
  }

  async buscarHistorialPasajero(pasajeroId) {
    return [...this.viajes.values()].filter((viaje) => viaje.pasajeroId === pasajeroId);
  }

  async buscarHistorialConductor(conductorId) {
    return [...this.viajes.values()].filter((viaje) => viaje.conductorId === conductorId);
  }

  async buscarEnCurso() {
    return [...this.viajes.values()].filter((viaje) =>
      [ESTADOS.ASIGNADO, ESTADOS.EN_CAMINO, ESTADOS.EN_ORIGEN, ESTADOS.EN_CURSO].includes(viaje.estado)
    );
  }
}

module.exports = { RepositorioViajesMemoria };
