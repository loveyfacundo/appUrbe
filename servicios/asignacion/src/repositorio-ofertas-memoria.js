const { ConflictoDeEstado } = require('../../viajes/src/dominio/errores/errores');

class RepositorioOfertasMemoria {
  constructor({ reloj = () => Date.now() } = {}) {
    this.reloj = reloj;
    this.ofertas = new Map();
  }

  async crear({ identificadorViaje, candidatos, ttlMs }) {
    if (!this.ofertas.has(identificadorViaje)) {
      this.ofertas.set(identificadorViaje, {
        identificadorViaje,
        candidatos: structuredClone(candidatos),
        indice: 0,
        venceEnMs: this.reloj() + ttlMs,
        estado: 'ACTIVE'
      });
    }
    return this.obtener(identificadorViaje);
  }

  async obtener(identificadorViaje) {
    const oferta = this.ofertas.get(identificadorViaje);
    return oferta ? structuredClone(oferta) : null;
  }

  async listarActivas() {
    return [...this.ofertas.values()]
      .filter((oferta) => oferta.estado === 'ACTIVE')
      .map((oferta) => structuredClone(oferta));
  }

  async listarAgotadas() {
    return [...this.ofertas.values()]
      .filter((oferta) => oferta.estado === 'EXHAUSTED')
      .map((oferta) => oferta.identificadorViaje);
  }

  async listarParaConductor(conductorId) {
    return [...this.ofertas.values()]
      .filter((oferta) =>
        oferta.estado === 'ACTIVE' &&
        oferta.venceEnMs > this.reloj() &&
        oferta.candidatos[oferta.indice]?.id === conductorId
      )
      .map((oferta) => structuredClone(oferta));
  }

  async rechazar({ identificadorViaje, conductorId, ttlMs }) {
    const oferta = this.ofertas.get(identificadorViaje);
    this._validarOfertaActiva(oferta, conductorId);
    oferta.indice += 1;
    if (oferta.indice >= oferta.candidatos.length) {
      oferta.estado = 'EXHAUSTED';
      oferta.venceEnMs = this.reloj();
    } else {
      oferta.venceEnMs = this.reloj() + ttlMs;
    }
    return structuredClone(oferta);
  }

  async aceptar({ identificadorViaje, conductorId }) {
    const oferta = this.ofertas.get(identificadorViaje);
    this._validarOfertaActiva(oferta, conductorId);
    oferta.estado = 'ACCEPTED';
    oferta.aceptadoPor = conductorId;
    return structuredClone(oferta);
  }

  async verificarActiva({ identificadorViaje, conductorId }) {
    this._validarOfertaActiva(this.ofertas.get(identificadorViaje), conductorId);
  }

  async cancelar(identificadorViaje) {
    const oferta = this.ofertas.get(identificadorViaje);
    if (!oferta || oferta.estado !== 'ACTIVE') return;
    oferta.estado = 'CANCELLED';
    oferta.actualizadoEnMs = this.reloj();
  }

  async procesarVencidas({ ttlMs }) {
    const agotadas = [];
    for (const oferta of this.ofertas.values()) {
      if (oferta.estado !== 'ACTIVE' || oferta.venceEnMs > this.reloj()) continue;
      oferta.indice += 1;
      if (oferta.indice >= oferta.candidatos.length) {
        oferta.estado = 'EXHAUSTED';
        oferta.venceEnMs = this.reloj();
        agotadas.push(oferta.identificadorViaje);
      } else {
        oferta.venceEnMs = this.reloj() + ttlMs;
      }
    }
    return agotadas;
  }

  _validarOfertaActiva(oferta, conductorId) {
    if (!oferta || oferta.estado !== 'ACTIVE') {
      throw new ConflictoDeEstado('No hay una oferta activa para este viaje');
    }
    if (oferta.venceEnMs <= this.reloj()) {
      throw new ConflictoDeEstado('La oferta venció');
    }
    if (oferta.candidatos[oferta.indice]?.id !== conductorId) {
      throw new ConflictoDeEstado('La oferta no corresponde al conductor');
    }
  }
}

module.exports = { RepositorioOfertasMemoria };
