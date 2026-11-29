const TIEMPO_VIDA_IDEMPOTENCIA_MS = 24 * 60 * 60 * 1000;

function clonarRespuesta(respuesta) {
  return JSON.parse(JSON.stringify(respuesta));
}

function crearEjecutorIdempotenteMemoria() {
  const operaciones = new Map();
  const candados = new Map();

  return async function ejecutarIdempotenteMemoria({
    clave,
    huella,
    ejecutar,
    crearErrorConflicto,
    tiempoVidaMs = TIEMPO_VIDA_IDEMPOTENCIA_MS
  }) {
    const anterior = candados.get(clave) || Promise.resolve();
    let liberar;
    const turno = new Promise((resolve) => {
      liberar = resolve;
    });
    const cola = anterior.then(() => turno);
    candados.set(clave, cola);
    await anterior;

    try {
      const registrada = operaciones.get(clave);
      if (registrada && registrada.expiraEn > Date.now()) {
        if (registrada.huella !== huella) throw crearErrorConflicto();
        return clonarRespuesta(registrada.respuesta);
      }

      const respuesta = await ejecutar();
      operaciones.set(clave, {
        huella,
        respuesta: clonarRespuesta(respuesta),
        expiraEn: Date.now() + tiempoVidaMs
      });
      return respuesta;
    } finally {
      liberar();
      if (candados.get(clave) === cola) candados.delete(clave);
    }
  };
}

async function ejecutarIdempotentePostgres({
  pool,
  clave,
  huella,
  ejecutar,
  crearErrorConflicto,
  tiempoVidaMs = TIEMPO_VIDA_IDEMPOTENCIA_MS
}) {
  const cliente = await pool.connect();
  try {
    await cliente.query('BEGIN');
    await cliente.query('SELECT pg_advisory_xact_lock(hashtext($1))', [clave]);
    await cliente.query(
      'DELETE FROM idempotencia WHERE clave = $1 AND expira_en <= NOW()',
      [clave]
    );
    const anterior = await cliente.query(
      `SELECT huella, respuesta
         FROM idempotencia
        WHERE clave = $1`,
      [clave]
    );
    if (anterior.rowCount > 0) {
      if (anterior.rows[0].huella !== huella) throw crearErrorConflicto();
      await cliente.query('COMMIT');
      return anterior.rows[0].respuesta;
    }

    const respuesta = await ejecutar(cliente);
    await cliente.query(
      `INSERT INTO idempotencia (clave, huella, respuesta, expira_en)
       VALUES ($1, $2, $3::jsonb, NOW() + ($4 * INTERVAL '1 millisecond'))`,
      [clave, huella, JSON.stringify(respuesta), tiempoVidaMs]
    );
    await cliente.query('COMMIT');
    return respuesta;
  } catch (error) {
    try {
      await cliente.query('ROLLBACK');
    } catch (rollbackError) {
      error.rollbackError = rollbackError;
    }
    throw error;
  } finally {
    cliente.release();
  }
}

module.exports = {
  TIEMPO_VIDA_IDEMPOTENCIA_MS,
  crearEjecutorIdempotenteMemoria,
  ejecutarIdempotentePostgres
};
