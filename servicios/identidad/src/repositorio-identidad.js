const crypto = require('node:crypto');
const argon2 = require('argon2');
const {
  crearEjecutorIdempotenteMemoria,
  ejecutarIdempotentePostgres
} = require('../../../infraestructura/postgres/idempotencia');

class RepositorioIdentidadMemoria {
  constructor() {
    this.usuarios = new Map();
    this.ejecutarIdempotenteMemoria = crearEjecutorIdempotenteMemoria();
  }

  async ejecutarIdempotente(opciones) {
    return this.ejecutarIdempotenteMemoria(opciones);
  }

  async guardar(usuario) {
    if (this.usuarios.has(usuario.email.toLowerCase())) {
      const error = new Error('El email ya está registrado');
      error.code = '23505';
      throw error;
    }
    this.usuarios.set(usuario.email.toLowerCase(), usuario);
    return usuario;
  }

  async buscarPorEmail(email) {
    return this.usuarios.get(String(email).toLowerCase()) || null;
  }

  async buscarPorId(id) {
    return [...this.usuarios.values()].find((usuario) => usuario.id === id) || null;
  }

  async buscarNombrePorId(id) {
    return (await this.buscarPorId(id))?.name || null;
  }

  async actualizarHashPassword(email, passwordHash) {
    const usuario = this.usuarios.get(String(email).trim().toLowerCase());
    if (!usuario) return false;
    usuario.passwordHash = passwordHash;
    return true;
  }
}

class RepositorioIdentidadPostgres {
  constructor({ pool }) {
    if (!pool || typeof pool.query !== 'function') {
      throw new TypeError('RepositorioIdentidadPostgres requiere un pool PostgreSQL');
    }
    this.pool = pool;
  }

  async ejecutarIdempotente(opciones) {
    return ejecutarIdempotentePostgres({ pool: this.pool, ...opciones });
  }

  async guardar(usuario, cliente = this.pool) {
    const resultado = await cliente.query(
      `INSERT INTO usuarios
        (id, email, nombre, password_hash, activo, rol, permisos)
       VALUES ($1, $2, $3, $4, TRUE, $5, $6)
       RETURNING id, email, nombre, password_hash, activo, rol, permisos`,
      [
        usuario.id,
        usuario.email,
        usuario.name,
        usuario.passwordHash,
        usuario.role,
        usuario.permissions
      ]
    );
    return convertirUsuario(resultado.rows[0]);
  }

  async guardarAdministradorInicial(usuario, clienteExterno) {
    const guardar = async (cliente) => {
      await cliente.query(
        "SELECT pg_advisory_xact_lock(hashtext('appurbe:identity-bootstrap-admin'))"
      );
      const existente = await cliente.query(
        "SELECT 1 FROM usuarios WHERE rol = 'administrador' LIMIT 1"
      );
      if (existente.rowCount > 0) {
        const error = new Error('El administrador inicial ya fue creado');
        error.code = 'ADMIN_BOOTSTRAP_COMPLETE';
        throw error;
      }
      const resultado = await cliente.query(
        `INSERT INTO usuarios
          (id, email, nombre, password_hash, activo, rol, permisos)
         VALUES ($1, $2, $3, $4, TRUE, $5, $6)
         RETURNING id, email, nombre, password_hash, activo, rol, permisos`,
        [
          usuario.id,
          usuario.email,
          usuario.name,
          usuario.passwordHash,
          usuario.role,
          usuario.permissions
        ]
      );
      return convertirUsuario(resultado.rows[0]);
    };

    if (clienteExterno) return guardar(clienteExterno);

    const cliente = await this.pool.connect();
    try {
      await cliente.query('BEGIN');
      const resultado = await guardar(cliente);
      await cliente.query('COMMIT');
      return resultado;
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

  async buscarPorEmail(email, cliente = this.pool) {
    const resultado = await cliente.query(
      `SELECT id, email, nombre, password_hash, activo, rol, permisos
         FROM usuarios
        WHERE email = $1`,
      [String(email).trim().toLowerCase()]
    );
    return convertirUsuario(resultado.rows[0]);
  }

  async buscarPorId(id) {
    const resultado = await this.pool.query(
      `SELECT id, email, nombre, password_hash, activo, rol, permisos
         FROM usuarios
        WHERE id = $1`,
      [id]
    );
    return convertirUsuario(resultado.rows[0]);
  }

  async buscarNombrePorId(id) {
    const resultado = await this.pool.query(
      'SELECT nombre FROM usuarios WHERE id = $1',
      [id]
    );
    return resultado.rows[0]?.nombre || null;
  }

  async actualizarHashPassword(email, passwordHash) {
    const resultado = await this.pool.query(
      'UPDATE usuarios SET password_hash = $1 WHERE email = $2',
      [passwordHash, String(email).trim().toLowerCase()]
    );
    return resultado.rowCount === 1;
  }
}

function convertirUsuario(fila) {
  if (!fila) return null;
  return {
    id: fila.id,
    email: fila.email,
    name: fila.nombre,
    passwordHash: fila.password_hash,
    active: fila.activo,
    role: fila.rol,
    permissions: fila.permisos || []
  };
}

async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    throw new Error('La contraseña debe tener entre 8 y 1024 caracteres');
  }
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4
  });
}

function verificarHashScrypt(password, passwordHash) {
  const coincidencia = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/i.exec(passwordHash);
  if (!coincidencia) return false;
  const [, salt, hash] = coincidencia;
  const esperado = Buffer.from(hash, 'hex');
  const calculado = crypto.scryptSync(password, salt, 64);
  return esperado.length === calculado.length &&
    crypto.timingSafeEqual(esperado, calculado);
}

async function verificarPassword(password, passwordHash) {
  if (typeof password !== 'string' || password.length > 1024 ||
      typeof passwordHash !== 'string') return false;
  if (passwordHash.startsWith('scrypt:')) {
    return verificarHashScrypt(password, passwordHash);
  }
  if (!passwordHash.startsWith('$argon2id$')) return false;
  try {
    return await argon2.verify(passwordHash, password);
  } catch (error) {
    if (error instanceof TypeError) return false;
    throw error;
  }
}

module.exports = {
  RepositorioIdentidadMemoria,
  RepositorioIdentidadPostgres,
  hashPassword,
  verificarPassword
};
