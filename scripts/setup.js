const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const argon2 = require('argon2');
const { aplicarMigraciones } = require('../servicios/viajes/src/infra/db/aplicar-migraciones');

function cargarEntorno(ruta = path.resolve(__dirname, '..', '.env')) {
  if (!fs.existsSync(ruta)) return;
  for (const linea of fs.readFileSync(ruta, 'utf8').split(/\r?\n/)) {
    const entrada = linea.trim();
    if (!entrada || entrada.startsWith('#')) continue;
    const separador = entrada.indexOf('=');
    if (separador < 1) continue;
    const clave = entrada.slice(0, separador).trim();
    if (process.env[clave] !== undefined) continue;
    let valor = entrada.slice(separador + 1).trim();
    if ((valor.startsWith('"') && valor.endsWith('"')) ||
        (valor.startsWith("'") && valor.endsWith("'"))) {
      valor = valor.slice(1, -1);
    }
    process.env[clave] = valor;
  }
}

function conexionPostgres() {
  if (process.env.DATABASE_URL) {
    return process.env.DATABASE_URL;
  }
  const usuario = encodeURIComponent(process.env.POSTGRES_USER || 'appurbe');
  const password = encodeURIComponent(process.env.POSTGRES_PASSWORD || 'AppUrbe2026');
  const database = encodeURIComponent(process.env.POSTGRES_DB || 'appurbe');
  const puerto = process.env.POSTGRES_PORT || '55432';
  return `postgresql://${usuario}:${password}@127.0.0.1:${puerto}/${database}`;
}

async function guardarUsuario(pool, usuario) {
  const passwordHash = await argon2.hash(usuario.password, {
    type: argon2.argon2id
  });
  await pool.query(
    `INSERT INTO usuarios
      (id, email, nombre, password_hash, activo, rol, permisos)
     VALUES ($1, $2, $3, $4, TRUE, $5, $6)
     ON CONFLICT (email) DO UPDATE
     SET nombre = EXCLUDED.nombre,
         password_hash = EXCLUDED.password_hash,
         activo = TRUE,
         rol = EXCLUDED.rol,
         permisos = EXCLUDED.permisos,
         actualizado_en = NOW()`,
    [
      usuario.id,
      usuario.email,
      usuario.name,
      passwordHash,
      usuario.role,
      usuario.permissions
    ]
  );
}

async function limpiarEstadoDemo(pool, passengerId, driverId) {
  const activos = await pool.query(
    `SELECT id
       FROM viajes
      WHERE (pasajero_id = $1 OR conductor_id = $2)
        AND estado NOT IN (
          'COMPLETED',
          'NO_DRIVERS_AVAILABLE',
          'CANCELLED',
          'CANCELLED_BY_PASSENGER',
          'CANCELLED_BY_DRIVER',
          'CANCELLED_BY_OPERATOR'
        )`,
    [passengerId, driverId]
  );

  if (activos.rowCount === 0) return 0;

  const ids = activos.rows.map((fila) => fila.id);
  await pool.query(
    `DELETE FROM ofertas_asignacion
      WHERE viaje_id = ANY($1::uuid[])`,
    [ids]
  );
  await pool.query(
    `UPDATE viajes
        SET estado = 'CANCELLED_BY_OPERATOR',
            actualizado_en = NOW()
      WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  await pool.query(
    `INSERT INTO historial_estados_viaje
      (viaje_id, estado, actor_id, motivo, ocurrido_en)
     SELECT id, 'CANCELLED_BY_OPERATOR', NULL,
            'Reinicio del entorno demo', NOW()
       FROM viajes
      WHERE id = ANY($1::uuid[])`,
    [ids]
  );
  return ids.length;
}

async function main() {
  cargarEntorno();
  const pool = new Pool({ connectionString: conexionPostgres() });
  try {
    await aplicarMigraciones(pool);

    const password = 'Demo1234';
    const usuarios = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        email: 'pasajero.demo@appurbe.test',
        name: 'Pasajero Demo',
        role: 'pasajero',
        password,
        permissions: []
      },
      {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'chofer.demo@appurbe.test',
        name: 'Chofer Demo',
        role: 'chofer',
        password,
        permissions: ['trips:accept', 'location:update']
      },
      {
        id: '33333333-3333-4333-8333-333333333333',
        email: 'operador.demo@appurbe.test',
        name: 'Operador Demo',
        role: 'operador',
        password,
        permissions: ['trips:support']
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        email: 'admin.demo@appurbe.test',
        name: 'Administrador Demo',
        role: 'administrador',
        password,
        permissions: ['drivers:enable', 'config:manage']
      }
    ];

    const viajesReiniciados = await limpiarEstadoDemo(
      pool,
      usuarios[0].id,
      usuarios[1].id
    );

    for (const usuario of usuarios) {
      await guardarUsuario(pool, usuario);
    }

    await pool.query(
      `INSERT INTO conductores
        (id, usuario_id, licencia_numero, licencia_expira_en, disponible, activo)
       VALUES ($1, $2, $3, '2030-12-31', TRUE, TRUE)
       ON CONFLICT (usuario_id) DO UPDATE
       SET licencia_numero = EXCLUDED.licencia_numero,
           licencia_expira_en = EXCLUDED.licencia_expira_en,
           disponible = TRUE,
           activo = TRUE,
           actualizado_en = NOW()`,
      [
        usuarios[1].id,
        usuarios[1].id,
        'LIC-DEMO-001'
      ]
    );

    await pool.query(
      `INSERT INTO vehiculos
        (id, conductor_id, patente, marca, modelo, anio, capacidad, activo)
       VALUES ($1, $2, $3, $4, $5, 2022, 4, TRUE)
       ON CONFLICT (conductor_id) DO UPDATE
       SET patente = EXCLUDED.patente,
           marca = EXCLUDED.marca,
           modelo = EXCLUDED.modelo,
           anio = EXCLUDED.anio,
           capacidad = EXCLUDED.capacidad,
           activo = TRUE,
           actualizado_en = NOW()`,
      [
        '66666666-6666-4666-8666-666666666666',
        usuarios[1].id,
        'APP-500',
        'Demo',
        'AppUrbe'
      ]
    );

    console.log(JSON.stringify({
      event: 'demo_data_ready',
      users: usuarios.map(({ email, role }) => ({ email, role, password })),
      driverProfileEnabled: true,
      resetActiveTrips: viajesReiniciados
    }));
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(JSON.stringify({
    event: 'setup_failed',
    message: error.message
  }));
  process.exitCode = 1;
});
