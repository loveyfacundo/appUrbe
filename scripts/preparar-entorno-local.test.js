const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { prepararEntorno } = require('./preparar-entorno-local');

test('prepara .env y genera claves seguras cuando solo hay valores de ejemplo', (t) => {
  const directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'appurbe-env-'));
  t.after(() => fs.rmSync(directorio, { recursive: true, force: true }));

  assert.deepEqual(prepararEntorno(directorio), ['JWT_SECRET', 'IDENTITY_BOOTSTRAP_TOKEN']);

  const contenido = fs.readFileSync(path.join(directorio, '.env'), 'utf8');
  for (const clave of ['JWT_SECRET', 'IDENTITY_BOOTSTRAP_TOKEN']) {
    const valor = contenido.match(new RegExp(`^${clave}=(.+)$`, 'm'))?.[1];
    assert.match(valor, /^[a-f0-9]{64}$/);
  }
});

test('conserva claves personalizadas y genera solo la que falta', (t) => {
  const directorio = fs.mkdtempSync(path.join(os.tmpdir(), 'appurbe-env-'));
  t.after(() => fs.rmSync(directorio, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(directorio, '.env'),
    'JWT_SECRET=clave-personal-configurada-de-al-menos-32-caracteres\rAPP_PORT=3000\r'
  );

  assert.deepEqual(prepararEntorno(directorio), ['IDENTITY_BOOTSTRAP_TOKEN']);

  const contenido = fs.readFileSync(path.join(directorio, '.env'), 'utf8');
  assert.match(contenido, /^JWT_SECRET=clave-personal-configurada-de-al-menos-32-caracteres$/m);
  assert.match(contenido, /^IDENTITY_BOOTSTRAP_TOKEN=[a-f0-9]{64}$/m);
  assert.match(contenido, /^APP_PORT=3000$/m);
  assert.match(contenido, /^DATABASE_URL=postgresql:\/\/appurbe:AppUrbe2026@127\.0\.0\.1:55432\/appurbe$/m);
});
