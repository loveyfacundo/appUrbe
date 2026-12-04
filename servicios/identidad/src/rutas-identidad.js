const express = require('express');
const crypto = require('node:crypto');
const { exigirRol } = require('./servicio-identidad');
const { establecerCookieSesion, limpiarCookieSesion } = require('./cookie-sesion');
const {
  ErrorDeDominio,
  OperacionNoPermitida,
  RecursoNoEncontrado
} = require('../../viajes/src/dominio/errores/errores');
const { compilarEsquema } = require('../../viajes/src/infra/http/validadores/validar-esquema');
const {
  crearMetadataIdempotencia
} = require('../../viajes/src/infra/http/validadores/metadata-idempotencia');

const propiedadesUsuario = {
  name: { type: 'string', minLength: 2, maxLength: 100 },
  email: { type: 'string', format: 'email', maxLength: 254 },
  password: { type: 'string', minLength: 8, maxLength: 1024 },
  role: { type: 'string', enum: ['pasajero', 'chofer', 'operador', 'administrador'] }
};
const esquemaAdministradorInicial = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'password'],
  properties: {
    name: propiedadesUsuario.name,
    email: propiedadesUsuario.email,
    password: propiedadesUsuario.password
  }
});
const esquemaRegistro = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'password'],
  properties: propiedadesUsuario
});
const esquemaLogin = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['email', 'password'],
  properties: {
    email: propiedadesUsuario.email,
    password: propiedadesUsuario.password
  }
});
const esquemaUsuarioAdministrador = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['name', 'email', 'password', 'role'],
  properties: propiedadesUsuario
});

function compararSecreto(recibido, esperado) {
  if (typeof recibido !== 'string' || typeof esperado !== 'string') return false;
  const recibidoHash = crypto.createHash('sha256').update(recibido).digest();
  const esperadoHash = crypto.createHash('sha256').update(esperado).digest();
  return crypto.timingSafeEqual(recibidoHash, esperadoHash);
}

function crearRutasIdentidad({
  servicio,
  autenticar,
  limitarLogin,
  tokenAltaInicial = process.env.IDENTITY_BOOTSTRAP_TOKEN
}) {
  const router = express.Router();

  router.post('/bootstrap/administrador', async (req, res, next) => {
    try {
      esquemaAdministradorInicial(req.body);
      if (!tokenAltaInicial) {
        throw new ErrorDeDominio('SERVICE_UNAVAILABLE', 'El alta inicial de administrador no está configurada', 503);
      }
      if (!compararSecreto(req.get('x-bootstrap-token'), tokenAltaInicial)) {
        throw new ErrorDeDominio('UNAUTHORIZED', 'Token de alta inicial inválido', 401);
      }
      const sesion = await servicio.registrarAdministradorInicial({
        name: req.body.name,
        email: req.body.email,
        password: req.body.password,
        idempotencia: crearMetadataIdempotencia(req, {
          operacion: 'identity:bootstrap',
          datos: req.body
        })
      });
      establecerCookieSesion(res, req, sesion.accessToken, { maxAgeSegundos: sesion.expiresIn });
      res.status(201).json(sesion);
    } catch (error) {
      next(error);
    }
  });

  router.post(['/registro', '/registrar', '/auth/register'], async (req, res, next) => {
    try {
      esquemaRegistro(req.body);
      const role = req.body.role === undefined ? 'pasajero' : req.body.role;
      if (['administrador', 'operador'].includes(role)) {
        throw new OperacionNoPermitida('El alta de roles privilegiados requiere autenticación de administrador');
      }
      const sesion = await servicio.registrar({
        name: req.body.name,
        email: req.body.email,
        password: req.body.password,
        role,
        idempotencia: crearMetadataIdempotencia(req, {
          operacion: 'identity:register',
          datos: { ...req.body, role }
        })
      });
      establecerCookieSesion(res, req, sesion.accessToken, { maxAgeSegundos: sesion.expiresIn });
      res.status(201).json(sesion);
    } catch (error) {
      next(error);
    }
  });

  router.post(['/login', '/auth/login'], limitarLogin, async (req, res, next) => {
    try {
      esquemaLogin(req.body);
      const sesion = await servicio.login({
        email: req.body.email,
        password: req.body.password
      });
      establecerCookieSesion(res, req, sesion.accessToken, { maxAgeSegundos: sesion.expiresIn });
      res.status(200).json(sesion);
    } catch (error) {
      next(error);
    }
  });

  router.get(['/sesion', '/auth/session'], autenticar, async (req, res, next) => {
    try {
      let usuario;
      try {
        usuario = await servicio.obtenerPorId(req.actor.identificador);
      } catch (error) {
        if (error instanceof RecursoNoEncontrado) {
          limpiarCookieSesion(res, req);
          throw new ErrorDeDominio('UNAUTHORIZED', 'La sesión ya no es válida', 401);
        }
        throw error;
      }
      if (!usuario.active) {
        limpiarCookieSesion(res, req);
        throw new ErrorDeDominio('UNAUTHORIZED', 'La sesión ya no es válida', 401);
      }
      res.status(200).json({
        user: {
          id: usuario.id,
          name: usuario.name,
          email: usuario.email,
          role: usuario.role,
          permissions: usuario.permissions
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.post(['/logout', '/auth/logout'], (req, res) => {
    limpiarCookieSesion(res, req);
    res.status(200).json({ status: 'ok' });
  });

  router.post('/usuarios', autenticar, async (req, res, next) => {
    try {
      exigirRol(req.actor, ['administrador']);
      esquemaUsuarioAdministrador(req.body);
      const sesion = await servicio.registrar({
        name: req.body.name,
        email: req.body.email,
        password: req.body.password,
        role: req.body.role,
        idempotencia: crearMetadataIdempotencia(req, {
          operacion: 'identity:admin-user',
          actorId: req.actor.identificador,
          datos: req.body
        })
      });
      res.status(201).json(sesion);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

module.exports = { crearRutasIdentidad };
