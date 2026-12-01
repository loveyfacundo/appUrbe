const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { ServicioIdentidad } = require('../src/servicio-identidad');
const {
  RepositorioIdentidadMemoria,
  RepositorioIdentidadPostgres,
  verificarPassword
} = require('../src/repositorio-identidad');
const { ServicioFlota } = require('../../conductores/src/servicio-flota');
const {
  RepositorioFlotaMemoria,
  RepositorioFlotaPostgres
} = require('../../conductores/src/repositorio-flota');
const { aplicarMigraciones } = require('../../viajes/src/infra/db/aplicar-migraciones');
const { crearModuloViajes } = require('../../viajes/src/composicion');
const {
  ErrorDeValidacion,
  ConflictoDeEstado,
  OperacionNoPermitida,
  RecursoNoEncontrado
} = require('../../viajes/src/dominio/errores/errores');

const secret = 'clave-de-prueba-de-al-menos-32-caracteres';

test('la ubicación actual vence y deja de ser consultable tras su retención', async () => {
  const repositorio = new RepositorioFlotaMemoria();
  const conductorId = '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765';
  await repositorio.guardarPerfil({
    id: conductorId,
    habilitado: true,
    disponible: true
  });
  await repositorio.guardarUbicacion({
    conductorId,
    latitude: -34.6037,
    longitude: -58.3816,
    accuracyMeters: null,
    recordedAt: new Date(Date.now() - 16000).toISOString()
  });
  assert.equal(await repositorio.buscarUbicacion(conductorId), null);
  assert.equal(repositorio.ubicaciones.has(conductorId), false);
});

test('registro e inicio de sesión cumplen roles y contraseñas', async () => {
  const identidad = new ServicioIdentidad({ secret });
  const chofer = await identidad.registrar({
    name: 'Conductor Uno',
    email: 'chofer@appurbe.test',
    password: 'secreto123',
    role: 'chofer'
  });
  assert.equal(chofer.user.role, 'chofer');
  assert.ok(chofer.accessToken);
  assert.deepEqual(
    (await identidad.login({ email: 'chofer@appurbe.test', password: 'secreto123' })).user,
    chofer.user
  );
  await assert.rejects(
    () => identidad.login({ email: 'chofer@appurbe.test', password: 'incorrecta' }),
    (error) => error.estado === 401
  );
  await assert.rejects(
    () => identidad.registrar({ name: 'Corto', email: 'x', password: '123' }),
    ErrorDeValidacion
  );
});

test('usa Argon2id para nuevas contraseñas y migra hashes scrypt al iniciar sesión', async () => {
  const repositorio = new RepositorioIdentidadMemoria();
  const identidad = new ServicioIdentidad({ secret, repositorio });
  const registrada = await identidad.registrar({
    name: 'Usuario Nuevo',
    email: 'nuevo@appurbe.test',
    password: 'secreto123',
    role: 'pasajero'
  });
  const hashNuevo = repositorio.usuarios.get(registrada.user.email).passwordHash;
  assert.match(hashNuevo, /^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
  assert.equal(await verificarPassword('secreto123', hashNuevo), true);

  const salt = crypto.randomBytes(16).toString('hex');
  const hashAntiguo = crypto.scryptSync('clave-antigua', salt, 64).toString('hex');
  await repositorio.guardar({
    id: crypto.randomUUID(),
    email: 'antiguo@appurbe.test',
    name: 'Usuario Antiguo',
    passwordHash: `scrypt:${salt}:${hashAntiguo}`,
    active: true,
    role: 'pasajero',
    permissions: []
  });

  await identidad.login({
    email: 'antiguo@appurbe.test',
    password: 'clave-antigua'
  });
  const hashMigrado = repositorio.usuarios.get('antiguo@appurbe.test').passwordHash;
  assert.match(hashMigrado, /^\$argon2id\$/);
  assert.equal(await verificarPassword('clave-antigua', hashMigrado), true);
});

test('el repositorio de identidad usa parámetros para correos con carga de inyección SQL', async () => {
  const correoMalicioso = "' OR 1=1 --";
  let consultaEjecutada;
  const repositorio = new RepositorioIdentidadPostgres({
    pool: {
      query: async (...argumentos) => {
        consultaEjecutada = argumentos;
        return { rows: [] };
      }
    }
  });

  assert.equal(await repositorio.buscarPorEmail(correoMalicioso), null);
  assert.match(consultaEjecutada[0], /WHERE email = \$1/);
  assert.deepEqual(consultaEjecutada[1], [correoMalicioso.trim().toLowerCase()]);
});

test('la búsqueda geográfica parametriza una carga de inyección SQL', async () => {
  const latitudeMaliciosa = '0 OR 1=1 --';
  let consultaEjecutada;
  const repositorio = new RepositorioFlotaPostgres({
    pool: {
      query: async (...argumentos) => {
        consultaEjecutada = argumentos;
        return { rows: [] };
      }
    }
  });

  assert.deepEqual(await repositorio.buscarCercanos({
    latitude: latitudeMaliciosa,
    longitude: -58.3816,
    radiusMeters: 500
  }), []);
  assert.match(consultaEjecutada[0], /ST_MakePoint\(\$1, \$2\)/);
  assert.match(consultaEjecutada[0], /ST_DWithin\([\s\S]*\$3::double precision/);
  assert.equal(consultaEjecutada[0].includes(latitudeMaliciosa), false);
  assert.deepEqual(consultaEjecutada[1].slice(0, 3), [
    -58.3816,
    latitudeMaliciosa,
    500
  ]);
});

test('chofer necesita perfil, vehículo y habilitación antes de disponibilidad', async () => {
  const identidad = new ServicioIdentidad({ secret });
  const chofer = await identidad.registrar({
    name: 'Conductor Uno',
    email: 'chofer2@appurbe.test',
    password: 'secreto123',
    role: 'chofer'
  });
  const flota = new ServicioFlota();
  const actorChofer = {
    identificador: chofer.user.id,
    roles: ['chofer'],
    permisos: chofer.user.permissions
  };

  await assert.rejects(
    () => flota.cambiarDisponibilidad({ actor: actorChofer, conductorId: chofer.user.id, disponible: true }),
    (error) => error instanceof RecursoNoEncontrado || error instanceof ConflictoDeEstado
  );

  await flota.crearPerfil({
    actor: actorChofer,
    licenseNumber: 'LIC-123',
    licenseExpiresAt: '2030-01-01'
  });
  await flota.registrarVehiculo({
    actor: actorChofer,
    plate: 'AB123CD',
    brand: 'Toyota',
    model: 'Corolla',
    year: 2024,
    capacity: 4
  });

  await assert.rejects(
    () => flota.cambiarDisponibilidad({ actor: actorChofer, conductorId: chofer.user.id, disponible: true }),
    /no está habilitado/
  );

  const administrador = await identidad.registrar({
    name: 'Admin',
    email: 'admin@appurbe.test',
    password: 'secreto123',
    role: 'administrador'
  });
  const perfil = await flota.habilitar({
    actor: { identificador: administrador.user.id, roles: ['administrador'] },
    conductorId: chofer.user.id,
    habilitado: true
  });
  assert.equal(perfil.habilitado, true);

  await flota.cambiarDisponibilidad({
    actor: actorChofer,
    conductorId: chofer.user.id,
    disponible: true
  });
  const ubicacion = await flota.actualizarUbicacion({
    actor: actorChofer,
    conductorId: chofer.user.id,
    latitude: -34.6037,
    longitude: -58.3816
  });
  assert.equal(ubicacion.latitude, -34.6037);
  await assert.rejects(
    () => flota.listarDisponibles({ actor: actorChofer }),
    OperacionNoPermitida
  );
  assert.equal((await flota.listarDisponibles({
    actor: { identificador: administrador.user.id, roles: ['administrador'] }
  })).length, 1);
  const candidatos = await flota.listarCercanos({
    actor: { identificador: administrador.user.id, roles: ['administrador'] },
    latitude: -34.6037,
    longitude: -58.3816,
    radiusMeters: 500
  });
  assert.deepEqual(candidatos, [{
    driverId: chofer.user.id,
    distanceMeters: 0
  }]);
  await assert.rejects(
    () => flota.listarCercanos({
      actor: { identificador: administrador.user.id, roles: ['administrador'] },
      latitude: 91,
      longitude: -58.3816
    }),
    ErrorDeValidacion
  );
  await assert.rejects(
    () => flota.actualizarUbicacion({
      actor: actorChofer,
      conductorId: chofer.user.id,
      latitude: 91,
      longitude: -58.3816
    }),
    ErrorDeValidacion
  );
  await flota.cambiarDisponibilidad({
    actor: actorChofer,
    conductorId: chofer.user.id,
    disponible: false
  });
  await assert.rejects(
    () => flota.actualizarUbicacion({
      actor: actorChofer,
      conductorId: chofer.user.id,
      latitude: -34.6037,
      longitude: -58.3816
    }),
    ConflictoDeEstado
  );
  assert.equal(await flota.repositorio.buscarUbicacion(chofer.user.id), null);
  assert.deepEqual(await flota.listarCercanos({
    actor: { identificador: administrador.user.id, roles: ['administrador'] },
    latitude: -34.6037,
    longitude: -58.3816
  }), []);
});

test('roles no autorizados no pueden habilitar ni cambiar otro perfil', async () => {
  const flota = new ServicioFlota();
  const actorChofer = {
    identificador: '5a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
    roles: ['chofer']
  };
  await assert.rejects(
    () => flota.habilitar({
      actor: actorChofer,
      conductorId: '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
      habilitado: true
    }),
    OperacionNoPermitida
  );
  await assert.rejects(
    () => flota.cambiarDisponibilidad({
      actor: actorChofer,
      conductorId: '6a1d6a80-8fb2-4c6a-9c70-4e8d2fd2b765',
      disponible: true
    }),
    OperacionNoPermitida
  );
});

test('identidad y flota persisten en PostgreSQL entre instancias', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let driverId;
  let adminId;
  try {
    await aplicarMigraciones(pool);
    const identidad = new ServicioIdentidad({
      secret,
      repositorio: new RepositorioIdentidadPostgres({ pool })
    });
    const flota = new ServicioFlota({
      repositorio: new RepositorioFlotaPostgres({ pool })
    });
    const driver = await identidad.registrar({
      name: 'Conductor Persistente',
      email: `driver-${crypto.randomUUID()}@appurbe.test`,
      password: 'secreto123',
      role: 'chofer'
    });
    driverId = driver.user.id;
    const admin = await identidad.registrar({
      name: 'Admin Persistente',
      email: `admin-${crypto.randomUUID()}@appurbe.test`,
      password: 'secreto123',
      role: 'administrador'
    });
    adminId = admin.user.id;

    const actorChofer = {
      identificador: driverId,
      roles: ['chofer']
    };
    await flota.crearPerfil({
      actor: actorChofer,
      licenseNumber: `LIC-${crypto.randomUUID()}`,
      licenseExpiresAt: '2035-01-01'
    });
    await flota.registrarVehiculo({
      actor: actorChofer,
      plate: `TEST${crypto.randomUUID().slice(0, 8)}`,
      brand: 'Toyota',
      model: 'Corolla',
      year: 2024,
      capacity: 4
    });
    await flota.habilitar({
      actor: { identificador: adminId, roles: ['administrador'] },
      conductorId: driverId,
      habilitado: true
    });
    await flota.cambiarDisponibilidad({
      actor: actorChofer,
      conductorId: driverId,
      disponible: true
    });
    await flota.actualizarUbicacion({
      actor: actorChofer,
      conductorId: driverId,
      latitude: -34.6037,
      longitude: -58.3816,
      accuracyMeters: 8
    });

    const identidadTrasReinicio = new ServicioIdentidad({
      secret,
      repositorio: new RepositorioIdentidadPostgres({ pool })
    });
    const flotaTrasReinicio = new ServicioFlota({
      repositorio: new RepositorioFlotaPostgres({ pool })
    });
    const sesion = await identidadTrasReinicio.login({
      email: driver.user.email,
      password: 'secreto123'
    });
    assert.equal(sesion.user.id, driverId);
    assert.deepEqual(await flotaTrasReinicio.validarHabilitacion(driverId, {
      identificador: adminId,
      roles: ['administrador']
    }), {
      driverId,
      enabled: true,
      available: true,
      vehicleRegistered: true
    });
    const disponibles = await flotaTrasReinicio.listarDisponibles({
      actor: { identificador: adminId, roles: ['administrador'] }
    });
    const persistido = disponibles.find((conductor) => conductor.id === driverId);
    assert.equal(Object.hasOwn(persistido, 'location'), false);
    assert.equal(persistido.vehicle.brand, 'Toyota');
    const cercanos = await flotaTrasReinicio.listarCercanos({
      actor: { identificador: adminId, roles: ['administrador'] },
      latitude: -34.6037,
      longitude: -58.3816,
      radiusMeters: 500
    });
    assert.deepEqual(cercanos.map((candidato) => candidato.driverId), [driverId]);
  } finally {
    if (driverId) {
      await pool.query('DELETE FROM ubicaciones WHERE conductor_id = $1', [driverId]);
      await pool.query('DELETE FROM vehiculos WHERE conductor_id = $1', [driverId]);
      await pool.query('DELETE FROM conductores WHERE id = $1', [driverId]);
    }
    if (driverId || adminId) {
      await pool.query('DELETE FROM usuarios WHERE id = ANY($1::uuid[])', [
        [driverId, adminId].filter(Boolean)
      ]);
    }
    await pool.end();
  }
});

test('el servidor usa PostgreSQL para registrar y autenticar usuarios', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const { crearComposicionServidor } = require('../../viajes/src/composicion');
  const { crearServidor } = require('../../viajes/src/servidor');
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let userId;
  const modulo = crearModuloViajes({ pool });
  const composicion = crearComposicionServidor({
    modulo,
    secret,
    verificadorPostgres: { verificar: async () => {} }
  });
  const app = crearServidor({
    composicion,
    secret
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const correlationId = crypto.randomUUID();
  const email = `http-${crypto.randomUUID()}@appurbe.test`;

  try {
    const registro = await fetch(`${baseUrl}/api/v1/identidad/registro`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': correlationId,
        'idempotency-key': crypto.randomUUID()
      },
      body: JSON.stringify({
        name: 'Usuario HTTP Persistente',
        email,
        password: 'secreto123',
        role: 'pasajero'
      })
    });
    assert.equal(registro.status, 201);
    const sesion = await registro.json();
    userId = sesion.user.id;

    const login = await fetch(`${baseUrl}/api/v1/identidad/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': correlationId
      },
      body: JSON.stringify({ email, password: 'secreto123' })
    });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).user.id, userId);

    const consulta = await pool.query('SELECT id FROM usuarios WHERE id = $1', [userId]);
    assert.equal(consulta.rowCount, 1);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    if (userId) await pool.query('DELETE FROM usuarios WHERE id = $1', [userId]);
    await pool.end();
  }
});

test('HTTP completa el alta segura de administrador y el ciclo de flota', {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const { Pool } = require('pg');
  const { crearModuloViajes, crearComposicionServidor } = require('../../viajes/src/composicion');
  const { crearServidor } = require('../../viajes/src/servidor');
  const esquema = `test_identidad_${crypto.randomUUID().replace(/-/g, '')}`;
  const poolAdministrativo = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  let modulo;
  let pool;
  let server;
  try {
    await poolAdministrativo.query(`CREATE SCHEMA ${esquema}`);
    pool = new Pool({
      connectionString: process.env.TEST_DATABASE_URL,
      options: `-c search_path=${esquema},public`
    });
    await aplicarMigraciones(pool);

    const bootstrapToken = crypto.randomBytes(32).toString('hex');
    modulo = crearModuloViajes({ pool });
    const composicion = crearComposicionServidor({
      modulo,
      secret,
      verificadorPostgres: { verificar: async () => {} }
    });
    const app = crearServidor({
      composicion,
      secret,
      identityBootstrapToken: bootstrapToken,
      rateLimitPrefix: `test-identidad-flota:${crypto.randomUUID()}:`
    });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const correlationId = crypto.randomUUID();
    const jsonHeaders = {
      'content-type': 'application/json',
      'x-correlation-id': correlationId
    };
    const request = (path, {
      method = 'GET',
      token,
      bootstrap,
      body,
      idempotencyKey = crypto.randomUUID()
    } = {}) => fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...jsonHeaders,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(bootstrap ? { 'x-bootstrap-token': bootstrap } : {}),
        ...(method === 'POST' && idempotencyKey
          ? { 'idempotency-key': idempotencyKey }
          : {})
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    const badBootstrap = await request('/api/v1/identidad/bootstrap/administrador', {
      method: 'POST',
      bootstrap: 'token-incorrecto',
      body: { name: 'Admin', email: 'admin@test.local', password: 'secreto123' }
    });
    assert.equal(badBootstrap.status, 401);

    const bootstrapRequests = [
      {
        idempotencyKey: crypto.randomUUID(),
        body: {
          name: 'Administrador inicial',
          email: 'admin@test.local',
          password: 'secreto123'
        }
      },
      {
        idempotencyKey: crypto.randomUUID(),
        body: {
          name: 'Administrador concurrente',
          email: 'admin2@test.local',
          password: 'secreto123'
        }
      }
    ];
    const bootstraps = await Promise.all(bootstrapRequests.map((solicitud) =>
      request('/api/v1/identidad/bootstrap/administrador', {
        method: 'POST',
        bootstrap: bootstrapToken,
        body: solicitud.body,
        idempotencyKey: solicitud.idempotencyKey
      })
    ));
    assert.deepEqual(bootstraps.map((response) => response.status).sort(), [201, 409]);
    const indiceBootstrapGanador = bootstraps.findIndex((response) => response.status === 201);
    const bootstrap = bootstraps[indiceBootstrapGanador];
    const adminSession = await bootstrap.json();
    assert.equal(adminSession.user.role, 'administrador');
    const bootstrapRepetido = await request('/api/v1/identidad/bootstrap/administrador', {
      method: 'POST',
      bootstrap: bootstrapToken,
      body: bootstrapRequests[indiceBootstrapGanador].body,
      idempotencyKey: bootstrapRequests[indiceBootstrapGanador].idempotencyKey
    });
    assert.equal(bootstrapRepetido.status, 201);
    assert.deepEqual(await bootstrapRepetido.json(), adminSession);

    const registroSinClave = await request('/api/v1/identidad/registro', {
      method: 'POST',
      idempotencyKey: null,
      body: {
        name: 'Sin clave',
        email: `sin-clave-${crypto.randomUUID()}@test.local`,
        password: 'secreto123',
        role: 'pasajero'
      }
    });
    assert.equal(registroSinClave.status, 422);

    const usuarioAdminPayload = {
      name: 'Usuario por administrador',
      email: `admin-create-${crypto.randomUUID()}@test.local`,
      password: 'secreto123',
      role: 'operador'
    };
    const claveUsuarioAdmin = crypto.randomUUID();
    const [usuarioAdmin, usuarioAdminRepetido] = await Promise.all([
      request('/api/v1/identidad/usuarios', {
        method: 'POST',
        token: adminSession.accessToken,
        body: usuarioAdminPayload,
        idempotencyKey: claveUsuarioAdmin
      }),
      request('/api/v1/identidad/usuarios', {
        method: 'POST',
        token: adminSession.accessToken,
        body: usuarioAdminPayload,
        idempotencyKey: claveUsuarioAdmin
      })
    ]);
    assert.equal(usuarioAdmin.status, 201);
    assert.equal(usuarioAdminRepetido.status, 201);
    const sesionUsuarioAdmin = await usuarioAdmin.json();
    assert.deepEqual(await usuarioAdminRepetido.json(), sesionUsuarioAdmin);

    const payloadChofer = {
      name: 'Chofer de integración',
      email: `chofer-${crypto.randomUUID()}@test.local`,
      password: 'secreto123',
      role: 'chofer'
    };
    const claveRegistroChofer = crypto.randomUUID();
    const [registroChofer, registroChoferRepetido] = await Promise.all([
      request('/api/v1/identidad/registro', {
        method: 'POST',
        body: payloadChofer,
        idempotencyKey: claveRegistroChofer
      }),
      request('/api/v1/identidad/registro', {
        method: 'POST',
        body: payloadChofer,
        idempotencyKey: claveRegistroChofer
      })
    ]);
    assert.equal(registroChofer.status, 201);
    assert.equal(registroChoferRepetido.status, 201);
    const driverSession = await registroChofer.json();
    const driverId = driverSession.user.id;
    assert.deepEqual(await registroChoferRepetido.json(), driverSession);
    const registroConPayloadDistinto = await request('/api/v1/identidad/registro', {
      method: 'POST',
      body: { ...payloadChofer, name: 'Otro nombre' },
      idempotencyKey: claveRegistroChofer
    });
    assert.equal(registroConPayloadDistinto.status, 409);
    const usuariosChofer = await pool.query(
      'SELECT COUNT(*)::integer AS total FROM usuarios WHERE email = $1',
      [payloadChofer.email]
    );
    assert.equal(usuariosChofer.rows[0].total, 1);

    const payloadPerfil = {
      licenseNumber: 'LIC-HTTP-1',
      licenseExpiresAt: '2035-01-01'
    };
    const clavePerfil = crypto.randomUUID();
    const [perfil, perfilRepetido] = await Promise.all([
      request('/api/v1/conductores/perfil', {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadPerfil,
        idempotencyKey: clavePerfil
      }),
      request('/api/v1/conductores/perfil', {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadPerfil,
        idempotencyKey: clavePerfil
      })
    ]);
    assert.equal(perfil.status, 201);
    assert.deepEqual(await perfilRepetido.json(), await perfil.json());
    const perfilConPayloadDistinto = await request('/api/v1/conductores/perfil', {
      method: 'POST',
      token: driverSession.accessToken,
      body: { ...payloadPerfil, licenseNumber: 'LIC-OTRA' },
      idempotencyKey: clavePerfil
    });
    assert.equal(perfilConPayloadDistinto.status, 409);

    const payloadVehiculo = {
      plate: 'HTTP123',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2024,
      capacity: 4
    };
    const claveVehiculo = crypto.randomUUID();
    const [vehiculo, vehiculoRepetido] = await Promise.all([
      request('/api/v1/conductores/vehiculos', {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadVehiculo,
        idempotencyKey: claveVehiculo
      }),
      request('/api/v1/conductores/vehiculos', {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadVehiculo,
        idempotencyKey: claveVehiculo
      })
    ]);
    assert.equal(vehiculo.status, 201);
    assert.deepEqual(await vehiculoRepetido.json(), await vehiculo.json());
    const vehiculoConPayloadDistinto = await request('/api/v1/conductores/vehiculos', {
      method: 'POST',
      token: driverSession.accessToken,
      body: { ...payloadVehiculo, brand: 'Honda' },
      idempotencyKey: claveVehiculo
    });
    assert.equal(vehiculoConPayloadDistinto.status, 409);
    const vehiculos = await pool.query(
      'SELECT COUNT(*)::integer AS total FROM vehiculos WHERE conductor_id = $1',
      [driverId]
    );
    assert.equal(vehiculos.rows[0].total, 1);

    const habilitar = await request(`/api/v1/conductores/${driverId}/habilitacion`, {
      method: 'PATCH',
      token: adminSession.accessToken,
      body: { enabled: true }
    });
    assert.equal(habilitar.status, 200);
    assert.equal((await habilitar.json()).habilitado, true);

    const disponibilidad = await request(`/api/v1/conductores/${driverId}/disponibilidad`, {
      method: 'PATCH',
      token: driverSession.accessToken,
      body: { available: true }
    });
    assert.equal(disponibilidad.status, 200);

    const claveUbicacion = crypto.randomUUID();
    const payloadUbicacion = {
      latitude: -34.6037,
      longitude: -58.3816,
      accuracyMeters: 10
    };
    const [ubicacion, ubicacionRepetida] = await Promise.all([
      request(`/api/v1/conductores/${driverId}/ubicacion`, {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadUbicacion,
        idempotencyKey: claveUbicacion
      }),
      request(`/api/v1/conductores/${driverId}/ubicacion`, {
        method: 'POST',
        token: driverSession.accessToken,
        body: payloadUbicacion,
        idempotencyKey: claveUbicacion
      })
    ]);
    assert.equal(ubicacion.status, 200);
    assert.deepEqual(await ubicacionRepetida.json(), await ubicacion.json());
    const ubicacionInvalida = await request(`/api/v1/conductores/${driverId}/ubicacion`, {
      method: 'POST',
      token: driverSession.accessToken,
      body: { latitude: 91, longitude: -58.3816 }
    });
    assert.equal(ubicacionInvalida.status, 422);

    const listadoProhibido = await request('/api/v1/conductores/disponibles', {
      token: driverSession.accessToken
    });
    assert.equal(listadoProhibido.status, 403);

    const disponibles = await request('/api/v1/conductores/disponibles', {
      token: adminSession.accessToken
    });
    assert.equal(disponibles.status, 200);
    const candidato = (await disponibles.json()).find((conductor) => conductor.id === driverId);
    assert.equal(Object.hasOwn(candidato, 'location'), false);
    assert.equal(candidato.vehicle.plate, 'HTTP123');

    const cercanos = await request(
      '/api/v1/conductores/disponibles/cercanos?latitude=-34.6037&longitude=-58.3816&radiusMeters=500',
      { token: adminSession.accessToken }
    );
    assert.equal(cercanos.status, 200);
    assert.deepEqual(await cercanos.json(), [{ driverId, distanceMeters: 0 }]);

    await request(`/api/v1/conductores/${driverId}/disponibilidad`, {
      method: 'PATCH',
      token: driverSession.accessToken,
      body: { available: false }
    });
    const ubicacionChoferNoDisponible = await request(`/api/v1/conductores/${driverId}/ubicacion`, {
      method: 'POST',
      token: driverSession.accessToken,
      body: { latitude: -34.6037, longitude: -58.3816 }
    });
    assert.equal(ubicacionChoferNoDisponible.status, 409);
    const candidatosSinChofer = await request(
      '/api/v1/conductores/disponibles/cercanos?latitude=-34.6037&longitude=-58.3816',
      { token: adminSession.accessToken }
    );
    assert.deepEqual(await candidatosSinChofer.json(), []);
  } finally {
    try {
      if (server) {
        await new Promise((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
        });
      }
      await poolAdministrativo.query(`DROP SCHEMA IF EXISTS ${esquema} CASCADE`);
    } finally {
      try {
        if (modulo) await modulo.cerrar();
        else if (pool) await pool.end();
      } finally {
        await poolAdministrativo.end();
      }
    }
  }
});
