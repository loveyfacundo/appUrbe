const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { test, expect } = require('@playwright/test');

const requireContainers = process.env.E2E_REQUIRE_CONTAINERS === '1';

function iniciarServidorE2E() {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'servidor-e2e-local.js'), [], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, NODE_ENV: 'development' }
    });
    let stderr = '';
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error(`Timeout iniciando servidor E2E local\n${stderr}`));
    }, 15_000);

    child.on('message', (msg) => {
      if (msg?.type === 'ready') {
        clearTimeout(timeout);
        resolve({
          baseUrl: `http://127.0.0.1:${msg.port}`,
          adminToken: msg.adminToken,
          stop: () => new Promise((done) => {
            child.once('exit', () => done());
            if (child.connected) child.send({ type: 'stop' });
            else child.kill();
          })
        });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timeout);
      if (code !== 0) reject(new Error(`Servidor E2E finalizó (${code}): ${stderr}`));
    });
  });
}

async function mockExternalMapServices(context) {
  await context.route('https://tiles.openfreemap.org/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ version: 8, sources: {}, layers: [] })
  }));
  await context.route('https://router.project-osrm.org/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 'Ok',
      routes: [{
        geometry: {
          type: 'LineString',
          coordinates: [[-58.9866, -27.4514], [-58.9630589, -27.4315884]]
        }
      }]
    })
  }));
}

function attachBrowserMonitors(page) {
  const cspViolations = [];
  const pageErrors = [];
  page.on('securitypolicyviolation', (event) => cspViolations.push({
    directive: event.violatedDirective,
    blockedUri: event.blockedURI
  }));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  return { cspViolations, pageErrors };
}

test.describe('CI E2E full-stack en memoria (CSP, Cookie HttpOnly, Viaje y Mapa)', () => {
  test.skip(requireContainers, 'Se ejecuta en el modo CI local sin contenedores');

  let server;

  test.beforeAll(async () => {
    server = await iniciarServidorE2E();
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test('mantiene sesión en cookie HttpOnly sin exponer token en storage ni violar CSP', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: server.baseUrl });
    try {
      const page = await context.newPage();
      const monitors = attachBrowserMonitors(page);

      const response = await page.goto('/');
      expect(response.status()).toBe(200);
      const csp = response.headers()['content-security-policy'] || '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("worker-src 'self' blob:");
      expect(csp).not.toContain('unsafe-eval');

      const email = `e2e-cookie-${crypto.randomUUID().slice(0, 8)}@appurbe.test`;
      await page.getByRole('tab', { name: 'Crear cuenta' }).click();
      await page.getByLabel('Nombre y apellido').fill('Pasajero Cookie');
      await page.getByLabel('Correo electrónico').fill(email);
      await page.getByLabel('Contraseña').fill('Secreto1234');
      const respuestaRegistro = page.waitForResponse((response) =>
        response.url().endsWith('/api/v1/identidad/registro')
      );
      await page.getByRole('button', { name: /Crear mi cuenta/ }).click();
      const registro = await respuestaRegistro;
      expect(registro.status(), await registro.text()).toBe(201);

      await expect(page.getByRole('heading', { name: /Buen día, Pasajero\./ })).toBeVisible({ timeout: 10_000 });

      const browserState = await page.evaluate(() => {
        /* global document, window */
        return {
          documentCookie: document.cookie,
          sessionStorageKeys: Object.keys(window.sessionStorage),
          storedSession: window.sessionStorage.getItem('appurbe.session')
        };
      });
      expect(browserState.documentCookie).not.toContain('appurbe_session');
      expect(browserState.storedSession).toBeNull();
      expect(browserState.sessionStorageKeys.join(',')).not.toContain('accessToken');

      const cookies = await context.cookies();
      const sessionCookie = cookies.find((c) => c.name === 'appurbe_session');
      expect(sessionCookie).toBeTruthy();
      expect(sessionCookie.httpOnly).toBe(true);
      expect(sessionCookie.sameSite).toBe('Lax');

      await page.reload();
      await expect(page.getByRole('heading', { name: /Buen día, Pasajero\./ })).toBeVisible({ timeout: 10_000 });

      await page.getByRole('button', { name: 'Cerrar sesión' }).click();
      await expect(page.getByRole('button', { name: 'Entrar a mi cuenta' })).toBeVisible({ timeout: 10_000 });

      await page.reload();
      await expect(page.getByRole('button', { name: 'Entrar a mi cuenta' })).toBeVisible({ timeout: 10_000 });
      expect(monitors.cspViolations).toEqual([]);
      expect(monitors.pageErrors).toEqual([]);
    } finally {
      await context.close();
    }
  });

  test('completa un viaje, centra mapa en chofer, guarda notificaciones y finaliza sin pantalla azul', async ({ browser }) => {
    test.setTimeout(60_000);
    const driverContext = await browser.newContext({
      baseURL: server.baseUrl,
      permissions: ['geolocation'],
      geolocation: { latitude: -27.4514, longitude: -58.9866 }
    });
    const passengerContext = await browser.newContext({ baseURL: server.baseUrl });

    await mockExternalMapServices(driverContext);
    await mockExternalMapServices(passengerContext);

    try {
      const driverPage = await driverContext.newPage();
      const passengerPage = await passengerContext.newPage();
      const driverMonitors = attachBrowserMonitors(driverPage);
      const passengerMonitors = attachBrowserMonitors(passengerPage);

      // 1. Registro del chofer, carga de perfil y vehículo
      const driverEmail = `chofer-e2e-${crypto.randomUUID().slice(0, 8)}@appurbe.test`;
      await driverPage.goto('/');
      await driverPage.getByRole('tab', { name: 'Crear cuenta' }).click();
      await driverPage.getByLabel('Nombre y apellido').fill('Carlos Chofer');
      await driverPage.getByLabel('Quiero usar AppUrbe como').selectOption('chofer');
      await driverPage.getByLabel('Correo electrónico').fill(driverEmail);
      await driverPage.getByLabel('Contraseña').fill('Secreto1234');
      const respuestaRegistroChofer = driverPage.waitForResponse((response) =>
        response.url().endsWith('/api/v1/identidad/registro')
      );
      await driverPage.getByRole('button', { name: /Crear mi cuenta/ }).click();
      const registroChofer = await respuestaRegistroChofer;
      expect(registroChofer.status(), await registroChofer.text()).toBe(201);

      await expect(driverPage.getByRole('heading', { name: 'Tu próxima oportunidad.' })).toBeVisible({ timeout: 10_000 });
      await driverPage.getByLabel('Número de licencia').fill('LIC-E2E-123');
      await driverPage.getByLabel('Vencimiento de licencia').fill('2035-01-01');
      await driverPage.getByRole('button', { name: 'Crear perfil' }).click();

      await driverPage.getByLabel('Patente').fill('E2E123');
      await driverPage.getByLabel('Marca').fill('Toyota');
      await driverPage.getByLabel('Modelo').fill('Corolla');
      await driverPage.getByLabel('Año').fill('2024');
      await driverPage.getByRole('button', { name: 'Registrar vehículo' }).click();

      const driverIdMatch = await driverPage.locator('.banner strong').textContent();
      const driverId = driverIdMatch.trim();
      const enableRes = await fetch(`${server.baseUrl}/api/v1/conductores/${driverId}/habilitacion`, {
        method: 'PATCH',
        headers: {
          authorization: `Bearer ${server.adminToken}`,
          'content-type': 'application/json',
          'x-correlation-id': crypto.randomUUID()
        },
        body: JSON.stringify({ enabled: true })
      });
      expect(enableRes.status).toBe(200);

      await driverPage.reload();
      const availabilitySwitch = driverPage.getByRole('switch', { name: 'Disponibilidad' });
      await expect(availabilitySwitch).toBeVisible({ timeout: 10_000 });
      await availabilitySwitch.click();

      const centerDriverBtn = driverPage.getByRole('button', { name: 'Centrar mapa en la ubicación del chofer' });
      await expect(centerDriverBtn).toBeVisible({ timeout: 15_000 });
      await centerDriverBtn.click();

      // 2. Registro del pasajero y solicitud de viaje
      const passengerEmail = `pasajero-e2e-${crypto.randomUUID().slice(0, 8)}@appurbe.test`;
      await passengerPage.goto('/');
      await passengerPage.getByRole('tab', { name: 'Crear cuenta' }).click();
      await passengerPage.getByLabel('Nombre y apellido').fill('Lucía Pasajera');
      await passengerPage.getByLabel('Correo electrónico').fill(passengerEmail);
      await passengerPage.getByLabel('Contraseña').fill('Secreto1234');
      await passengerPage.getByRole('button', { name: /Crear mi cuenta/ }).click();

      await expect(passengerPage.getByRole('heading', { name: /Buen día, Lucía\./ })).toBeVisible({ timeout: 10_000 });
      await passengerPage.getByRole('button', { name: 'Origen', exact: true }).click();
      await passengerPage.getByRole('button', { name: /Plaza 25 de Mayo \(Centro\)/ }).click();
      await passengerPage.getByRole('button', { name: 'Destino', exact: true }).click();
      await passengerPage.getByRole('button', { name: /Shopping Sarmiento/ }).click();

      await passengerPage.getByRole('button', { name: /Calcular precio estimado/ }).click();
      const requestTripBtn = passengerPage.getByRole('button', { name: /Solicitar viaje/ });
      await expect(requestTripBtn).toBeVisible({ timeout: 10_000 });
      await requestTripBtn.click();

      // 3. Chofer acepta y completa el recorrido
      const acceptBtn = driverPage.getByRole('button', { name: 'Aceptar', exact: true });
      await expect(acceptBtn).toBeVisible({ timeout: 15_000 });
      await acceptBtn.click();

      await expect(passengerPage.getByText('Chofer asignado').first()).toBeVisible({ timeout: 15_000 });
      await driverPage.getByRole('button', { name: /Ya estoy en camino/ }).click();
      await expect(passengerPage.getByText('Chofer en camino').first()).toBeVisible({ timeout: 15_000 });
      await driverPage.getByRole('button', { name: /Marcar que llegué/ }).click();
      await expect(passengerPage.getByText('Chofer llegó').first()).toBeVisible({ timeout: 15_000 });
      await driverPage.getByRole('button', { name: /Iniciar viaje/ }).click();
      await expect(passengerPage.getByText('Viaje en curso').first()).toBeVisible({ timeout: 15_000 });

      await driverPage.getByRole('button', { name: /Finalizar viaje/ }).click();
      await expect(driverPage.getByText('Viaje finalizado.')).toBeVisible({ timeout: 10_000 });
      await expect(driverPage.getByRole('heading', { name: 'Tu próxima oportunidad.' })).toBeVisible({ timeout: 10_000 });

      // 4. Pasajero recibe las notificaciones en la campana del header
      await passengerPage.getByRole('button', { name: 'Notificaciones' }).click();
      const notifPanel = passengerPage.getByRole('region', { name: 'Notificaciones de esta sesión' });
      await expect(notifPanel).toBeVisible();
      await expect(notifPanel).toContainText('Viaje finalizado');

      expect(driverMonitors.cspViolations).toEqual([]);
      expect(driverMonitors.pageErrors).toEqual([]);
      expect(passengerMonitors.cspViolations).toEqual([]);
      expect(passengerMonitors.pageErrors).toEqual([]);
    } finally {
      await driverContext.close();
      await passengerContext.close();
    }
  });
});
