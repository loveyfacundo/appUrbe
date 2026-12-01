const { ESTADOS } = require('../../viajes/src/dominio/entidades/viaje');
const {
  DependenciaNoDisponible,
  ConflictoDeEstado
} = require('../../viajes/src/dominio/errores/errores');
const { RepositorioOfertasMemoria } = require('./repositorio-ofertas-memoria');
const { logger } = require('../../../observabilidad/logger-json');

class GestorOfertas {
  constructor({
    repositorioViajes,
    repositorioOfertas = new RepositorioOfertasMemoria(),
    buscadorConductores,
    aceptarAsignacion,
    ttlMs = Number(process.env.OFFER_TTL_SECONDS ?? 20) * 1000,
    temporizador = setTimeout,
    cancelarTemporizador = clearTimeout,
    reloj = () => Date.now(),
    alFallarVencimiento = (error) => logger.error('assignment.offer.expiration.failed', error)
  }) {
    if (!Number.isInteger(ttlMs) || ttlMs < 15000 || ttlMs > 30000) {
      throw new RangeError('El plazo de oferta debe estar entre 15000 y 30000 milisegundos');
    }
    this.repositorioViajes = repositorioViajes;
    this.repositorioOfertas = repositorioOfertas;
    this.repositorioViajes?.configurarRepositorioOfertas?.(repositorioOfertas);
    this.buscadorConductores = buscadorConductores;
    this.aceptarAsignacion = aceptarAsignacion;
    this.ttlMs = ttlMs;
    this.temporizador = temporizador;
    this.cancelarTemporizador = cancelarTemporizador;
    this.reloj = reloj;
    this.alFallarVencimiento = alFallarVencimiento;
    this.temporizadores = new Map();
    this.respuestasIdempotentes = new Map();
    this.iniciosEnCurso = new Map();
    this.procesamientoEnCurso = null;
  }

  async iniciarProcesador() {
    await this.procesarVencidas();
  }

  iniciar({ identificadorViaje, candidatos = null }) {
    const inicioExistente = this.iniciosEnCurso.get(identificadorViaje);
    if (inicioExistente) return inicioExistente;
    const inicio = this._iniciar({ identificadorViaje, candidatos }).finally(() => {
      this.iniciosEnCurso.delete(identificadorViaje);
    });
    this.iniciosEnCurso.set(identificadorViaje, inicio);
    return inicio;
  }

  async _iniciar({ identificadorViaje, candidatos }) {
    let viaje = await this.repositorioViajes.buscarPorId(identificadorViaje);
    if (!viaje) throw new ConflictoDeEstado('El viaje no existe');
    if (![ESTADOS.SOLICITADO, ESTADOS.DESPACHANDO].includes(viaje.estado)) {
      await this.repositorioOfertas.cancelar(identificadorViaje);
      this._cancelarTemporizador(identificadorViaje);
      return { tripId: identificadorViaje, status: viaje.estado, offer: null };
    }

    await this.procesarVencidas();
    let oferta = await this.repositorioOfertas.obtener(identificadorViaje);
    if (oferta?.estado === 'ACTIVE') {
      if (oferta.venceEnMs <= this.reloj()) {
        await this.procesarVencidas();
        oferta = await this.repositorioOfertas.obtener(identificadorViaje);
      }
      if (oferta?.estado === 'ACTIVE') {
        this._programarVencimiento(oferta);
        return this._respuestaOferta(identificadorViaje, oferta);
      }
    }
    if (oferta?.estado === 'EXHAUSTED') {
      const actualizado = await this._marcarSinConductores(viaje);
      return { tripId: identificadorViaje, status: actualizado.estado, offer: null };
    }
    if (oferta && oferta.estado !== 'CANCELLED') {
      return { tripId: identificadorViaje, status: viaje.estado, offer: null };
    }

    let conductores;
    try {
      conductores = candidatos || await this.buscadorConductores({ viaje });
    } catch (error) {
      throw new DependenciaNoDisponible('No se pudo consultar conductores disponibles');
    }
    if (!Array.isArray(conductores)) {
      throw new TypeError('buscadorConductores debe devolver una lista');
    }
    if (conductores.some((conductor) => !conductor || typeof conductor.id !== 'string')) {
      throw new TypeError('Cada candidato debe incluir un identificador de conductor');
    }
    if (conductores.length === 0) {
      const actualizado = await this.repositorioViajes.marcarSinConductor(identificadorViaje);
      return { tripId: identificadorViaje, status: actualizado.estado, offer: null };
    }
    if (viaje.estado === ESTADOS.SOLICITADO) {
      viaje = await this.repositorioViajes.iniciarDespacho(identificadorViaje);
    }
    if (viaje.estado !== ESTADOS.DESPACHANDO) {
      return { tripId: identificadorViaje, status: viaje.estado, offer: null };
    }
    oferta = await this.repositorioOfertas.crear({
      identificadorViaje,
      candidatos: conductores,
      ttlMs: this.ttlMs
    });
    this._programarVencimiento(oferta);
    return this._respuestaOferta(identificadorViaje, oferta);
  }

  async responder({
    identificadorViaje,
    conductorId,
    aceptar,
    asignarConductor,
    claveIdempotencia,
    idCorrelacion
  }) {
    const viaje = await this.repositorioViajes.buscarPorId(identificadorViaje);
    if (!viaje) throw new ConflictoDeEstado('El viaje no existe');
    if (typeof aceptar !== 'boolean') {
      throw new ConflictoDeEstado('La respuesta a la oferta debe ser aceptar o rechazar');
    }
    const huella = JSON.stringify({ identificadorViaje, aceptar });
    const respuestaAnterior = this._buscarRespuestaIdempotente(
      claveIdempotencia,
      conductorId,
      huella
    );
    if (respuestaAnterior) return respuestaAnterior;

    let oferta = await this.repositorioOfertas.obtener(identificadorViaje);
    if (!oferta || oferta.estado !== 'ACTIVE') {
      throw new ConflictoDeEstado('No hay una oferta activa para este viaje');
    }
    if (oferta.candidatos[oferta.indice]?.id !== conductorId) {
      throw new ConflictoDeEstado('La oferta no corresponde al conductor');
    }
    if (oferta.venceEnMs <= this.reloj()) {
      await this.procesarVencidas();
      throw new ConflictoDeEstado('La oferta venció');
    }
    if (viaje.estado !== ESTADOS.DESPACHANDO) {
      await this.repositorioOfertas.cancelar(identificadorViaje);
      this._cancelarTemporizador(identificadorViaje);
      throw new ConflictoDeEstado('El viaje ya no admite respuestas a ofertas');
    }

    if (aceptar) {
      const resultadoAsignacion = asignarConductor
        ? await asignarConductor()
        : this.aceptarAsignacion
          ? await this.aceptarAsignacion({
            identificadorViaje,
            conductorId,
            idCorrelacion
          })
          : await this._asignarConductorEnRepositorio(viaje, conductorId);
      const resultado = asignarConductor
        ? resultadoAsignacion
        : {
          tripId: resultadoAsignacion.tripId || resultadoAsignacion.identificador ||
            identificadorViaje,
          status: resultadoAsignacion.status || resultadoAsignacion.estado,
          driverId: resultadoAsignacion.driverId || conductorId
        };
      this._cancelarTemporizador(identificadorViaje);
      return this._guardarRespuestaIdempotente(
        claveIdempotencia,
        conductorId,
        huella,
        resultado
      );
    }

    oferta = await this.repositorioOfertas.rechazar({
      identificadorViaje,
      conductorId,
      ttlMs: this.ttlMs
    });
    if (oferta.estado === 'EXHAUSTED') {
      const actualizado = await this._marcarSinConductores(viaje);
      const resultado = {
        tripId: identificadorViaje,
        status: actualizado.estado,
        offer: null
      };
      return this._guardarRespuestaIdempotente(
        claveIdempotencia,
        conductorId,
        huella,
        resultado
      );
    }
    this._programarVencimiento(oferta);
    const resultado = { tripId: identificadorViaje, status: ESTADOS.DESPACHANDO };
    return this._guardarRespuestaIdempotente(
      claveIdempotencia,
      conductorId,
      huella,
      resultado
    );
  }

  async _asignarConductorEnRepositorio(viaje, conductorId) {
    const asignado = await this.repositorioViajes.asignarConductor({
      identificadorViaje: viaje.identificador,
      conductorId,
      requiereOferta: true
    });
    return { tripId: viaje.identificador, status: asignado.estado, driverId: conductorId };
  }

  _buscarRespuestaIdempotente(claveIdempotencia, conductorId, huella) {
    if (!claveIdempotencia) return null;
    const clave = `${conductorId}:${claveIdempotencia}`;
    const anterior = this.respuestasIdempotentes.get(clave);
    if (!anterior) return null;
    if (anterior.expiraEnMs <= this.reloj()) {
      this.respuestasIdempotentes.delete(clave);
      return null;
    }
    if (anterior.huella !== huella) {
      throw new ConflictoDeEstado('La clave de idempotencia ya fue utilizada por otra respuesta');
    }
    return structuredClone(anterior.respuesta);
  }

  _guardarRespuestaIdempotente(claveIdempotencia, conductorId, huella, respuesta) {
    if (!claveIdempotencia) return respuesta;
    this.respuestasIdempotentes.set(`${conductorId}:${claveIdempotencia}`, {
      huella,
      respuesta: structuredClone(respuesta),
      expiraEnMs: this.reloj() + 24 * 60 * 60 * 1000
    });
    return respuesta;
  }

  async listarParaConductor(conductorId) {
    await this.procesarVencidas();
    const ofertas = await this.repositorioOfertas.listarParaConductor(conductorId);
    const respuesta = [];
    for (const oferta of ofertas) {
      const viaje = oferta.viaje ||
        await this.repositorioViajes.buscarPorId(oferta.identificadorViaje);
      if (!viaje || viaje.estado !== ESTADOS.DESPACHANDO) {
        await this.repositorioOfertas.cancelar(oferta.identificadorViaje);
        this._cancelarTemporizador(oferta.identificadorViaje);
        continue;
      }
      const conductor = oferta.candidatos[oferta.indice];
      respuesta.push({
        tripId: oferta.identificadorViaje,
        expiresAt: new Date(oferta.venceEnMs).toISOString(),
        ttlSeconds: Math.ceil((oferta.venceEnMs - this.reloj()) / 1000),
        distanceMeters: conductor.distanceMeters,
        origin: {
          latitude: viaje.origen.latitud,
          longitude: viaje.origen.longitud,
          address: viaje.origen.direccion
        },
        destination: {
          latitude: viaje.destino.latitud,
          longitude: viaje.destino.longitud,
          address: viaje.destino.direccion
        }
      });
    }
    return respuesta;
  }

  async tieneOfertaActiva(identificadorViaje) {
    const oferta = await this.repositorioOfertas.obtener(identificadorViaje);
    return oferta?.estado === 'ACTIVE' && oferta.venceEnMs > this.reloj();
  }

  tieneOferta(identificadorViaje) {
    return this.temporizadores.has(identificadorViaje);
  }

  async conductoresConOfertaActiva() {
    await this.procesarVencidas();
    const ofertas = await this.repositorioOfertas.listarActivas();
    return ofertas
      .map((oferta) => oferta.candidatos[oferta.indice]?.id)
      .filter(Boolean);
  }

  async cancelar(identificadorViaje) {
    await this.repositorioOfertas.cancelar(identificadorViaje);
    this._cancelarTemporizador(identificadorViaje);
  }

  cerrar() {
    for (const temporizador of this.temporizadores.values()) {
      this.cancelarTemporizador(temporizador);
    }
    this.temporizadores.clear();
    this.respuestasIdempotentes.clear();
  }

  _cancelarTemporizador(identificadorViaje) {
    const temporizador = this.temporizadores.get(identificadorViaje);
    if (temporizador === undefined) return;
    this.cancelarTemporizador(temporizador);
    this.temporizadores.delete(identificadorViaje);
  }

  _programarVencimiento(oferta) {
    this._cancelarTemporizador(oferta.identificadorViaje);
    const temporizador = this.temporizador(() => {
      this.temporizadores.delete(oferta.identificadorViaje);
      return this.procesarVencidas().catch(this.alFallarVencimiento);
    }, Math.max(0, oferta.venceEnMs - this.reloj()));
    temporizador.unref?.();
    this.temporizadores.set(oferta.identificadorViaje, temporizador);
  }

  async _programarActivas() {
    for (const oferta of await this.repositorioOfertas.listarActivas()) {
      this._programarVencimiento(oferta);
    }
  }

  async procesarVencidas() {
    if (this.procesamientoEnCurso) return this.procesamientoEnCurso;
    this.procesamientoEnCurso = this._procesarVencidas().finally(() => {
      this.procesamientoEnCurso = null;
    });
    return this.procesamientoEnCurso;
  }

  async _procesarVencidas() {
    await this.repositorioOfertas.procesarVencidas({
      ttlMs: this.ttlMs
    });
    for (const identificadorViaje of await this.repositorioOfertas.listarAgotadas()) {
      const viaje = await this.repositorioViajes.buscarPorId(identificadorViaje);
      if (viaje?.estado === ESTADOS.DESPACHANDO) {
        await this._marcarSinConductores(viaje);
      }
    }
    await this._programarActivas();
  }

  async _marcarSinConductores(viaje) {
    return this.repositorioViajes.marcarSinConductor(viaje.identificador);
  }

  _respuestaOferta(identificadorViaje, oferta) {
    const conductor = oferta.candidatos[oferta.indice];
    return {
      tripId: identificadorViaje,
      status: ESTADOS.DESPACHANDO,
      offer: {
        driverId: conductor.id,
        expiresAt: new Date(oferta.venceEnMs).toISOString(),
        ttlSeconds: Math.ceil((oferta.venceEnMs - this.reloj()) / 1000)
      }
    };
  }
}

module.exports = { GestorOfertas };
