class RepositorioViajes {
  async guardar() {
    throw new Error('RepositorioViajes.guardar debe ser implementado');
  }

  async buscarPorId() {
    throw new Error('RepositorioViajes.buscarPorId debe ser implementado');
  }

  async iniciarDespacho() {
    throw new Error('RepositorioViajes.iniciarDespacho debe ser implementado');
  }

  async marcarSinConductor() {
    throw new Error('RepositorioViajes.marcarSinConductor debe ser implementado');
  }
}

module.exports = { RepositorioViajes };
