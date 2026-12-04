const test = require('node:test');
const assert = require('node:assert/strict');
const { crearEncabezadosSeguridad } = require('../src/infra/http/middlewares/seguridad');

// Ejecuta el middleware sin levantar el servidor y captura las cabeceras que agrega.
async function ejecutarMiddleware(middleware) {
  const headers = new Map();
  await new Promise((resolve, reject) => {
    middleware({}, {
      setHeader(nombre, valor) {
        headers.set(nombre.toLowerCase(), valor);
      },
      removeHeader(nombre) {
        headers.delete(nombre.toLowerCase());
      }
    }, (error) => error ? reject(error) : resolve());
  });
  return headers;
}

test('CSP se envía como política activa y restringe los recursos a fuentes declaradas', async () => {
  const headers = await ejecutarMiddleware(crearEncabezadosSeguridad(false, false));
  const politica = headers.get('content-security-policy');

  // La política debe aplicarse directamente, no quedar solo en modo de reporte.
  assert.ok(politica, 'el middleware debe emitir Content-Security-Policy');
  assert.equal(headers.has('content-security-policy-report-only'), false);

  // Se separan las directivas para comprobar cada permiso de forma independiente.
  const directivas = Object.fromEntries(politica.split(';').map((directiva) => {
    const [nombre, ...valores] = directiva.trim().split(/\s+/);
    return [nombre, valores];
  }));
  const contiene = (nombre, valor) => directivas[nombre]?.includes(valor) === true;

  // Limita el contenido a la aplicación y a los proveedores necesarios para mapas y rutas.
  assert.deepEqual(directivas['default-src'], ["'self'"]);
  assert.deepEqual(directivas['script-src'], ["'self'"]);
  assert.ok(contiene('style-src', "'self'"));
  assert.ok(contiene('img-src', 'https://tiles.openfreemap.org'));
  assert.ok(contiene('connect-src', 'https://router.project-osrm.org'));

  // Bloquea contenido embebido, cambios de base y formularios hacia otros sitios.
  assert.deepEqual(directivas['object-src'], ["'none'"]);
  assert.deepEqual(directivas['base-uri'], ["'self'"]);
  assert.deepEqual(directivas['frame-ancestors'], ["'none'"]);
  assert.deepEqual(directivas['form-action'], ["'self'"]);

  // Evita permisos inseguros y orígenes ajenos a la lista explícita.
  assert.equal(politica.includes("'unsafe-eval'"), false);
  assert.equal(politica.includes('https://sitio-no-autorizado.test'), false);
});

test('CSP exige HTTPS cuando FORCE_HTTPS está activo', async () => {
  const headers = await ejecutarMiddleware(crearEncabezadosSeguridad(false, true));

  // Pide al navegador actualizar automáticamente las solicitudes HTTP a HTTPS.
  assert.match(headers.get('content-security-policy'), /upgrade-insecure-requests/);
});
