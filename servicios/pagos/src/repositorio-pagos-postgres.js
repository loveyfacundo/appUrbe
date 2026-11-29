const crypto = require('node:crypto');
const {
  ejecutarIdempotentePostgres
} = require('../../../infraestructura/postgres/idempotencia');
const { ConflictoDeEstado } = require('../../viajes/src/dominio/errores/errores');

class RepositorioPagosPostgres {
  constructor({ pool }) {
    if (!pool || typeof pool.query !== 'function') {
      throw new TypeError('RepositorioPagosPostgres requiere un pool PostgreSQL');
    }
    this.pool = pool;
  }

  async capturar({ tripId, passengerId, amount, currency, claveIdempotencia }) {
    const huella = JSON.stringify({ tripId, passengerId, amount, currency });
    return ejecutarIdempotentePostgres({
      pool: this.pool,
      clave: claveIdempotencia,
      huella,
      crearErrorConflicto: () => new ConflictoDeEstado(
        'La clave de idempotencia fue reutilizada con otro cobro'
      ),
      ejecutar: async (cliente) => {
        await cliente.query(
          `INSERT INTO pagos
            (id, viaje_id, pasajero_id, monto, moneda, estado)
           VALUES ($1, $2, $3, $4, $5, 'CAPTURED')
           ON CONFLICT (viaje_id) DO NOTHING`,
          [crypto.randomUUID(), tripId, passengerId, amount, currency]
        );
        const resultado = await cliente.query(
          `SELECT id, viaje_id, pasajero_id, monto, moneda, estado, creado_en
             FROM pagos
            WHERE viaje_id = $1`,
          [tripId]
        );
        const existente = convertirPago(resultado.rows[0]);
        if (!existente ||
            existente.passengerId !== passengerId ||
            existente.amount !== amount ||
            existente.currency !== currency) {
          throw new ConflictoDeEstado('El viaje ya tiene un cobro diferente');
        }
        return existente;
      }
    });
  }

  async buscarPorViaje(tripId) {
    const resultado = await this.pool.query(
      `SELECT id, viaje_id, pasajero_id, monto, moneda, estado, creado_en
         FROM pagos
        WHERE viaje_id = $1`,
      [tripId]
    );
    return convertirPago(resultado.rows[0]);
  }
}

function convertirPago(fila) {
  if (!fila) return null;
  return {
    id: fila.id,
    tripId: fila.viaje_id,
    passengerId: fila.pasajero_id,
    amount: fila.monto,
    currency: fila.moneda,
    status: fila.estado,
    capturedAt: new Date(fila.creado_en).toISOString()
  };
}

module.exports = { RepositorioPagosPostgres };
