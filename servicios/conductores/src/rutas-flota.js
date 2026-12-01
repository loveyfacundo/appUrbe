const express = require('express');
const { compilarEsquema } = require('../../viajes/src/infra/http/validadores/validar-esquema');
const {
  crearMetadataIdempotencia
} = require('../../viajes/src/infra/http/validadores/metadata-idempotencia');

const esquemaPerfil = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['licenseNumber', 'licenseExpiresAt'],
  properties: {
    licenseNumber: { type: 'string', minLength: 1, maxLength: 64 },
    licenseExpiresAt: {
      anyOf: [
        { type: 'string', format: 'date' },
        { type: 'string', format: 'date-time' }
      ]
    }
  }
});
const esquemaVehiculo = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['plate', 'brand', 'model', 'year'],
  properties: {
    plate: { type: 'string', minLength: 2, maxLength: 16 },
    brand: { type: 'string', minLength: 1, maxLength: 64 },
    model: { type: 'string', minLength: 1, maxLength: 64 },
    year: { type: 'integer', minimum: 1950, maximum: 2200 },
    capacity: { type: 'integer', minimum: 1, maximum: 20 }
  }
});
const esquemaHabilitacion = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['enabled'],
  properties: { enabled: { type: 'boolean' } }
});
const esquemaDisponibilidad = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['available'],
  properties: { available: { type: 'boolean' } }
});
const esquemaUbicacion = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['latitude', 'longitude'],
  properties: {
    latitude: { type: 'number', minimum: -90, maximum: 90 },
    longitude: { type: 'number', minimum: -180, maximum: 180 },
    accuracyMeters: {
      anyOf: [
        { type: 'number', minimum: 0 },
        { type: 'null' }
      ]
    }
  }
});
const esquemaConsultaCercana = compilarEsquema({
  type: 'object',
  additionalProperties: false,
  required: ['latitude', 'longitude'],
  properties: {
    latitude: { type: 'string', pattern: '^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)$' },
    longitude: { type: 'string', pattern: '^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)$' },
    radiusMeters: { type: 'string', pattern: '^(?:\\d+(?:\\.\\d+)?|\\.\\d+)$' }
  }
});
const esquemaConductorId = compilarEsquema({ type: 'string', format: 'uuid' });

function conManejoDeErrores(manejador) {
  return async (req, res, next) => {
    try {
      await manejador(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function crearRutasFlota({ servicio, autenticar, limitarOperaciones }) {
  const router = express.Router();

  router.use(autenticar);
  if (limitarOperaciones) router.use(limitarOperaciones);

  router.post('/perfil', conManejoDeErrores(async (req, res) => {
    esquemaPerfil(req.body);
    res.status(201).json(await servicio.crearPerfil({
      actor: req.actor,
      licenseNumber: req.body.licenseNumber,
        licenseExpiresAt: req.body.licenseExpiresAt,
        idempotencia: crearMetadataIdempotencia(req, {
          operacion: 'fleet:profile',
          actorId: req.actor.identificador,
          datos: req.body
        })
    }));
  }));

  router.post(['/vehiculos', '/:conductorId/vehiculo'], conManejoDeErrores(async (req, res) => {
    esquemaVehiculo(req.body);
    const actor = req.actor;
    const conductorId = req.params.conductorId || actor.identificador;
    if (req.params.conductorId) esquemaConductorId(conductorId, 'params.conductorId');
    res.status(201).json(await servicio.registrarVehiculo({
      actor,
      conductorId,
      plate: req.body.plate,
      brand: req.body.brand,
      model: req.body.model,
      year: req.body.year,
      capacity: req.body.capacity,
      idempotencia: crearMetadataIdempotencia(req, {
        operacion: 'fleet:vehicle',
        actorId: actor.identificador,
        datos: { ...req.body, conductorId }
      })
    }));
  }));

  router.patch('/:conductorId/habilitacion', conManejoDeErrores(async (req, res) => {
    esquemaConductorId(req.params.conductorId, 'params.conductorId');
    esquemaHabilitacion(req.body);
    res.status(200).json(await servicio.habilitar({
      actor: req.actor,
      conductorId: req.params.conductorId,
      habilitado: req.body.enabled
    }));
  }));

  router.patch('/:conductorId/disponibilidad', conManejoDeErrores(async (req, res) => {
    esquemaConductorId(req.params.conductorId, 'params.conductorId');
    esquemaDisponibilidad(req.body);
    res.status(200).json(await servicio.cambiarDisponibilidad({
      actor: req.actor,
      conductorId: req.params.conductorId,
      disponible: req.body.available
    }));
  }));

  router.post('/:conductorId/ubicacion', conManejoDeErrores(async (req, res) => {
    esquemaConductorId(req.params.conductorId, 'params.conductorId');
    esquemaUbicacion(req.body);
    const accuracyMeters = req.body.accuracyMeters ?? null;
    res.status(200).json(await servicio.actualizarUbicacion({
      actor: req.actor,
      conductorId: req.params.conductorId,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      accuracyMeters,
      idempotencia: crearMetadataIdempotencia(req, {
        operacion: 'fleet:location',
        actorId: req.actor.identificador,
        datos: { ...req.body, accuracyMeters }
      })
    }));
  }));

  router.get('/disponibles/cercanos', conManejoDeErrores(async (req, res) => {
    esquemaConsultaCercana(req.query, 'query');
    res.status(200).json(await servicio.listarCercanos({
      actor: req.actor,
      latitude: Number(req.query.latitude),
      longitude: Number(req.query.longitude),
      radiusMeters: req.query.radiusMeters === undefined
        ? 5000
        : Number(req.query.radiusMeters)
    }));
  }));

  router.get('/disponibles', conManejoDeErrores(async (req, res) => {
    res.status(200).json(await servicio.listarDisponibles({ actor: req.actor }));
  }));

  router.get('/:conductorId/habilitacion', conManejoDeErrores(async (req, res) => {
    esquemaConductorId(req.params.conductorId, 'params.conductorId');
    res.status(200).json(await servicio.validarHabilitacion(
      req.params.conductorId,
      req.actor
    ));
  }));

  return router;
}

module.exports = { crearRutasFlota };
