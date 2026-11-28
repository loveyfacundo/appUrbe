const crypto = require('node:crypto');
const { RepositorioIdentidadMemoria, hashPassword, verificarPassword } = require('./repositorio-identidad');
const {
  ErrorDeValidacion,
  RecursoNoEncontrado,
  OperacionNoPermitida,
  ErrorDeDominio
} = require('../../viajes/src/dominio/errores/errores');

const ROLES = new Set(['pasajero', 'chofer', 'operador', 'administrador']);
const PERMISOS_POR_ROL = new Map([
  ['administrador', ['drivers:enable', 'drivers:disable', 'vehicles:register', 'drivers:read:available']],
  ['operador', ['trips:read', 'trips:cancel', 'drivers:read:available']],
  ['chofer', ['drivers:self', 'drivers:location', 'trips:accept']],
  ['pasajero', ['trips:create', 'trips:read', 'trips:cancel']]
]);

function validarDatosUsuario({ name, email, password, role }) {
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 100) {
    throw new ErrorDeValidacion('name debe tener entre 2 y 100 caracteres');
  }
  if (typeof email !== 'string' || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new ErrorDeValidacion('email no es válido');
  }
  if (!ROLES.has(role)) throw new ErrorDeValidacion('role no es válido');
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024) {
    throw new ErrorDeValidacion('password debe tener entre 8 y 1024 caracteres');
  }
}

function crearToken({ sub, roles, permissions = [], secret, expiresInSeconds = 3600 }) {
  const codificar = (valor) => Buffer.from(JSON.stringify(valor)).toString('base64url');
  const header = codificar({ alg: 'HS256', typ: 'JWT' });
  const payload = codificar({
    sub,
    roles,
    permissions,
    exp: Math.floor(Date.now() / 1000) + expiresInSeconds
  });
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

class ServicioIdentidad {
  constructor({ repositorio = new RepositorioIdentidadMemoria(), secret }) {
    this.repositorio = repositorio;
    this.secret = secret;
  }

  async registrar({ name, email, password, role = 'pasajero', idempotencia }) {
    if (!this.secret) throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'La autenticación no está configurada', 503);
    const usuario = await this._crearUsuario({ name, email, password, role });

    try {
      return await this._ejecutarIdempotente(idempotencia, async (cliente) => {
        if (await this.repositorio.buscarPorEmail(usuario.email, cliente)) {
          throw new ErrorDeDominio('CONFLICT', 'El email ya está registrado', 409);
        }
        await this.repositorio.guardar(usuario, cliente);
        return this._respuestaSesion(usuario);
      });
    } catch (error) {
      if (error.code === '23505') {
        throw new ErrorDeDominio('CONFLICT', 'El email ya está registrado', 409);
      }
      throw error;
    }
  }

  async registrarAdministradorInicial({ name, email, password, idempotencia }) {
    if (!this.secret) throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'La autenticación no está configurada', 503);
    if (typeof this.repositorio.guardarAdministradorInicial !== 'function') {
      throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'El alta inicial requiere persistencia PostgreSQL', 503);
    }
    const usuario = await this._crearUsuario({
      name,
      email,
      password,
      role: 'administrador'
    });
    try {
      return await this._ejecutarIdempotente(idempotencia, async (cliente) => {
        await this.repositorio.guardarAdministradorInicial(usuario, cliente);
        return this._respuestaSesion(usuario);
      });
    } catch (error) {
      if (error.code === 'ADMIN_BOOTSTRAP_COMPLETE') {
        throw new ErrorDeDominio('CONFLICT', 'El administrador inicial ya fue creado', 409);
      }
      if (error.code === '23505') {
        throw new ErrorDeDominio('CONFLICT', 'El email ya está registrado', 409);
      }
      throw error;
    }
  }

  async login({ email, password }) {
    if (!this.secret) throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'La autenticación no está configurada', 503);
    if (typeof email !== 'string' || email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
        typeof password !== 'string' || password.length > 1024) {
      throw new ErrorDeValidacion('Las credenciales no son válidas');
    }
    const usuario = await this.repositorio.buscarPorEmail(email.trim().toLowerCase());
    if (!usuario || !usuario.active || !await verificarPassword(password, usuario.passwordHash)) {
      throw new ErrorDeDominio('UNAUTHORIZED', 'Credenciales inválidas', 401);
    }
    if (usuario.passwordHash.startsWith('scrypt:')) {
      const passwordHash = await hashPassword(password);
      const actualizado = await this.repositorio.actualizarHashPassword(usuario.email, passwordHash);
      if (!actualizado) throw new Error('No se pudo actualizar el hash de contraseña');
      usuario.passwordHash = passwordHash;
    }
    return this._respuestaSesion(usuario);
  }

  async obtenerPorId(id) {
    const usuario = await this.repositorio.buscarPorId(id);
    if (!usuario) throw new RecursoNoEncontrado('El usuario no existe');
    return usuario;
  }

  _respuestaSesion(usuario) {
    if (!this.secret) throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'La autenticación no está configurada', 503);
    const accessToken = crearToken({
      sub: usuario.id,
      roles: [usuario.role],
      permissions: usuario.permissions,
      secret: this.secret
    });
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: 3600,
      user: {
        id: usuario.id,
        name: usuario.name,
        email: usuario.email,
        role: usuario.role,
        permissions: usuario.permissions
      }
    };
  }

  async _ejecutarIdempotente(idempotencia, ejecutar) {
    if (!idempotencia) return ejecutar(undefined);
    if (typeof this.repositorio.ejecutarIdempotente !== 'function') {
      throw new ErrorDeDominio(
        'SERVICE_UNAVAILABLE',
        'El repositorio no admite operaciones idempotentes',
        503
      );
    }
    return this.repositorio.ejecutarIdempotente({
      ...idempotencia,
      ejecutar,
      crearErrorConflicto: () => new ErrorDeDominio(
        'CONFLICT',
        'La clave de idempotencia ya fue utilizada por otra operación',
        409
      )
    });
  }

  async _crearUsuario({ name, email, password, role }) {
    validarDatosUsuario({ name, email, password, role });

    let passwordHash;
    try {
      passwordHash = await hashPassword(password);
    } catch (error) {
      throw new ErrorDeValidacion(error.message);
    }
    return {
      id: crypto.randomUUID(),
      name: name.trim(),
      email: email.trim().toLowerCase(),
      passwordHash,
      active: true,
      role,
      permissions: [...PERMISOS_POR_ROL.get(role)]
    };
  }
}

function exigirRol(actor, roles) {
  if (!actor?.roles?.some((role) => roles.includes(role))) {
    throw new OperacionNoPermitida();
  }
}

module.exports = { ServicioIdentidad, crearToken, exigirRol };
