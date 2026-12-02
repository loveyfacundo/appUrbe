const { ejecutarEnTransaccion } = require('../../viajes/src/infra/db/transaccion');
const { ConflictoDeEstado } = require('../../viajes/src/dominio/errores/errores');

class RepositorioOfertasPostgres {
  constructor({ pool }) {
    if (!pool || typeof pool.query !== 'function' || typeof pool.connect !== 'function') {
      throw new TypeError('RepositorioOfertasPostgres requiere un pool PostgreSQL');
    }
    this.pool = pool;
  }

  async crear({ identificadorViaje, candidatos, ttlMs }) {
    await this.pool.query(
      `INSERT INTO ofertas_asignacion
         (viaje_id, candidatos, indice, vence_en, estado)
       VALUES ($1, $2::jsonb, 0,
               NOW() + ($3::double precision * INTERVAL '1 millisecond'),
               'ACTIVE')
       ON CONFLICT (viaje_id) DO NOTHING`,
      [identificadorViaje, JSON.stringify(candidatos), ttlMs]
    );
    return this.obtener(identificadorViaje);
  }

  async obtener(identificadorViaje) {
    const resultado = await this.pool.query(
      `SELECT viaje_id, candidatos, indice, vence_en, estado,
              GREATEST(0, CEIL(EXTRACT(EPOCH FROM
                (vence_en - clock_timestamp())) * 1000))::bigint AS restante_ms
         FROM ofertas_asignacion
        WHERE viaje_id = $1`,
      [identificadorViaje]
    );
    return this._convertir(resultado.rows[0]);
  }

  async listarActivas() {
    const resultado = await this.pool.query(
      `SELECT viaje_id, candidatos, indice, vence_en, estado,
              GREATEST(0, CEIL(EXTRACT(EPOCH FROM
                (vence_en - clock_timestamp())) * 1000))::bigint AS restante_ms
         FROM ofertas_asignacion
        WHERE estado = 'ACTIVE'`
    );
    return resultado.rows.map((fila) => this._convertir(fila));
  }

  async listarAgotadas() {
    const resultado = await this.pool.query(
      `SELECT viaje_id
         FROM ofertas_asignacion
        WHERE estado = 'EXHAUSTED'`
    );
    return resultado.rows.map((fila) => fila.viaje_id);
  }

  async listarParaConductor(conductorId) {
    const resultado = await this.pool.query(
      `SELECT o.viaje_id, o.candidatos, o.indice, o.vence_en, o.estado,
              GREATEST(0, CEIL(EXTRACT(EPOCH FROM
                (o.vence_en - clock_timestamp())) * 1000))::bigint AS restante_ms,
              v.origen, v.destino, v.estado AS estado_viaje
         FROM ofertas_asignacion o
         JOIN viajes v ON v.id = o.viaje_id
        WHERE o.estado = 'ACTIVE'
          AND o.vence_en > clock_timestamp()
          AND v.estado = 'DISPATCHING'
          AND o.candidatos -> o.indice ->> 'id' = $1
        ORDER BY o.vence_en, o.viaje_id`,
      [conductorId]
    );
    return resultado.rows.map((fila) => ({
      ...this._convertir(fila),
      viaje: {
        origen: fila.origen,
        destino: fila.destino,
        estado: fila.estado_viaje
      }
    }));
  }

  async rechazar({ identificadorViaje, conductorId, ttlMs }) {
    return ejecutarEnTransaccion(this.pool, async (cliente) => {
      const resultado = await cliente.query(
        `SELECT candidatos, indice, vence_en, estado,
                vence_en > clock_timestamp() AS vigente
           FROM ofertas_asignacion
          WHERE viaje_id = $1
          FOR UPDATE`,
        [identificadorViaje]
      );
      const oferta = resultado.rows[0];
      this._validarOfertaActiva(oferta, conductorId);
      const siguienteIndice = oferta.indice + 1;
      const agotada = siguienteIndice >= oferta.candidatos.length;
      const actualizado = await cliente.query(
        `UPDATE ofertas_asignacion
            SET indice = $2,
                vence_en = CASE
                  WHEN $3 THEN clock_timestamp()
                  ELSE clock_timestamp() + ($4::double precision * INTERVAL '1 millisecond')
                END,
                estado = CASE WHEN $3 THEN 'EXHAUSTED' ELSE 'ACTIVE' END,
                actualizado_en = clock_timestamp()
          WHERE viaje_id = $1
        RETURNING viaje_id, candidatos, indice, vence_en, estado,
                  GREATEST(0, CEIL(EXTRACT(EPOCH FROM
                    (vence_en - clock_timestamp())) * 1000))::bigint AS restante_ms`,
        [identificadorViaje, siguienteIndice, agotada, ttlMs]
      );
      return this._convertir(actualizado.rows[0]);
    });
  }

  async cancelar(identificadorViaje) {
    await this.pool.query(
      `UPDATE ofertas_asignacion
          SET estado = 'CANCELLED', actualizado_en = clock_timestamp()
        WHERE viaje_id = $1 AND estado = 'ACTIVE'`,
      [identificadorViaje]
    );
  }

  async procesarVencidas({ ttlMs }) {
    return ejecutarEnTransaccion(this.pool, async (cliente) => {
      const vencidas = await cliente.query(
        `SELECT o.viaje_id, o.candidatos, o.indice, v.estado AS estado_viaje
           FROM ofertas_asignacion o
           LEFT JOIN viajes v ON v.id = o.viaje_id
          WHERE o.estado = 'ACTIVE'
            AND o.vence_en <= clock_timestamp()
          ORDER BY o.vence_en
          LIMIT 100
          FOR UPDATE OF o SKIP LOCKED`
      );
      const agotadas = [];
      for (const oferta of vencidas.rows) {
        if (oferta.estado_viaje !== 'DISPATCHING') {
          await cliente.query(
            `UPDATE ofertas_asignacion
                SET estado = 'CANCELLED', actualizado_en = clock_timestamp()
              WHERE viaje_id = $1`,
            [oferta.viaje_id]
          );
          continue;
        }

        const siguienteIndice = oferta.indice + 1;
        const agotada = siguienteIndice >= oferta.candidatos.length;
        await cliente.query(
          `UPDATE ofertas_asignacion
              SET indice = $2,
                  vence_en = CASE
                    WHEN $3 THEN clock_timestamp()
                    ELSE clock_timestamp() + ($4::double precision * INTERVAL '1 millisecond')
                  END,
                  estado = CASE WHEN $3 THEN 'EXHAUSTED' ELSE 'ACTIVE' END,
                  actualizado_en = clock_timestamp()
            WHERE viaje_id = $1`,
          [oferta.viaje_id, siguienteIndice, agotada, ttlMs]
        );
        if (agotada) agotadas.push(oferta.viaje_id);
      }
      return agotadas;
    });
  }

  _convertir(fila) {
    if (!fila) return null;
    return {
      identificadorViaje: fila.viaje_id,
      candidatos: fila.candidatos,
      indice: fila.indice,
      venceEnMs: fila.restante_ms === undefined
        ? new Date(fila.vence_en).getTime()
        : Date.now() + Number(fila.restante_ms),
      estado: fila.estado
    };
  }

  _validarOfertaActiva(oferta, conductorId) {
    if (!oferta || oferta.estado !== 'ACTIVE') {
      throw new ConflictoDeEstado('No hay una oferta activa para este viaje');
    }
    if (!oferta.vigente) throw new ConflictoDeEstado('La oferta venció');
    if (oferta.candidatos[oferta.indice]?.id !== conductorId) {
      throw new ConflictoDeEstado('La oferta no corresponde al conductor');
    }
  }
}

module.exports = { RepositorioOfertasPostgres };
