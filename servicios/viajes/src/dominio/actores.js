function esChofer(actor) {
  return actor?.roles?.some((rol) => rol === 'chofer' || rol === 'conductor') === true;
}

function esPasajero(actor) {
  return actor?.roles?.includes('pasajero') === true;
}

module.exports = { esChofer, esPasajero };
