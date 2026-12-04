const { test, expect } = require('@playwright/test');

const appUrl = process.env.APP_URL || 'http://127.0.0.1:3000';
const requireContainers = process.env.E2E_REQUIRE_CONTAINERS === '1';

async function checkBackendReady() {
  try {
    const response = await fetch(`${appUrl}/health/ready`, {
      signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body?.status === 'ok';
  } catch {
    return false;
  }
}

async function signIn(page, email, password) {
  await page.goto('/');
  await page.getByLabel('Correo electrónico').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Entrar a mi cuenta' }).click();
}

test.describe('Viaje completo E2E sobre contenedores', () => {
  let backendReady = false;

  test.beforeAll(async () => {
    if (!requireContainers) return;
    backendReady = await checkBackendReady();
    if (!backendReady && requireContainers) {
      throw new Error(
        `El stack de contenedores no está listo en ${appUrl}/health/ready. Ejecutá "docker compose up -d --build" y "npm run setup".`
      );
    }
  });

  test('pasajero y chofer completan un viaje de punta a punta en el frontend real', async ({ browser }) => {
    test.skip(!requireContainers || !backendReady, `Requiere contenedores activos en ${appUrl} (npm run test:e2e:containers).`);
    test.setTimeout(60_000);

    const driverContext = await browser.newContext({
      baseURL: appUrl,
      permissions: ['geolocation'],
      geolocation: { latitude: -27.4428, longitude: -58.9792 }
    });
    const passengerContext = await browser.newContext({ baseURL: appUrl });

    try {
      const driverPage = await driverContext.newPage();
      const passengerPage = await passengerContext.newPage();

      await signIn(driverPage, 'chofer.demo@appurbe.test', 'Demo1234');
      await expect(driverPage.getByRole('heading', { name: 'Tu próxima oportunidad.' })).toBeVisible({
        timeout: 10_000
      });
      await driverPage.setViewportSize({ width: 1200, height: 900 });
      const layout = await driverPage.locator('.content').evaluate((content) => {
        const view = content.ownerDocument.defaultView;
        return {
          maxWidth: view.getComputedStyle(content).maxWidth,
          columns: view.getComputedStyle(content.querySelector('.two-column')).gridTemplateColumns
        };
      });
      expect(layout.maxWidth).toBe('1320px');
      expect(layout.columns.trim().split(/\s+/)).toHaveLength(1);

      const availabilitySwitch = driverPage.getByRole('switch');
      await expect(availabilitySwitch).toBeVisible({ timeout: 10_000 });
      if ((await availabilitySwitch.getAttribute('aria-checked')) !== 'true') {
        await availabilitySwitch.click();
      }
      await expect(
        driverPage.getByText('Compartiendo ubicación para recibir ofertas.')
      ).toBeVisible({ timeout: 15_000 });

      await signIn(passengerPage, 'pasajero.demo@appurbe.test', 'Demo1234');
      await expect(passengerPage.getByRole('heading', { name: /Buen día, Pasajero\./ })).toBeVisible({
        timeout: 10_000
      });

      await passengerPage.getByRole('button', { name: /Calcular estimación/ }).click();
      await expect(passengerPage.getByText('Estimación del viaje')).toBeVisible({ timeout: 10_000 });
      await passengerPage.getByRole('button', { name: /Confirmar y solicitar viaje/ }).click();
      await expect(passengerPage.getByText('Buscando chofer').first()).toBeVisible({ timeout: 10_000 });

      const acceptButton = driverPage.getByRole('button', { name: 'Aceptar oferta' });
      await expect(acceptButton).toBeVisible({ timeout: 20_000 });
      await acceptButton.click();

      const arrivingButton = driverPage.getByRole('button', { name: /Ya estoy en camino/ });
      await expect(arrivingButton).toBeVisible({ timeout: 10_000 });

      await expect(passengerPage.getByText('Chofer asignado').first()).toBeVisible({ timeout: 15_000 });
      await expect(passengerPage.getByText('Siguiendo el viaje por calles.')).toBeVisible();

      await arrivingButton.click();
      const markArrivedButton = driverPage.getByRole('button', { name: /Marcar que llegué/ });
      await expect(markArrivedButton).toBeVisible({ timeout: 10_000 });
      await expect(passengerPage.getByText('Chofer en camino').first()).toBeVisible({ timeout: 15_000 });
      await markArrivedButton.click();
      const startTripButton = driverPage.getByRole('button', { name: /Iniciar viaje/ });
      await expect(startTripButton).toBeVisible({ timeout: 10_000 });
      await expect(passengerPage.getByText('Chofer llegó').first()).toBeVisible({ timeout: 15_000 });

      await startTripButton.click();
      const finishTripButton = driverPage.getByRole('button', { name: /Finalizar viaje/ });
      await expect(finishTripButton).toBeVisible({ timeout: 10_000 });
      await expect(passengerPage.getByText('Viaje en curso').first()).toBeVisible({ timeout: 15_000 });

      await finishTripButton.click();
      await expect(driverPage.getByText('Viaje finalizado.')).toBeVisible({ timeout: 10_000 });
      await expect(
        passengerPage.getByText('Viaje finalizado. Ya está disponible en tu historial.')
      ).toBeVisible({ timeout: 15_000 });

      await passengerPage.getByRole('button', { name: 'Mis viajes' }).click();
      await expect(passengerPage.getByRole('heading', { name: 'Historial reciente' })).toBeVisible({
        timeout: 10_000
      });
      await expect(passengerPage.getByText(/Viaje finalizado/).first()).toBeVisible({
        timeout: 10_000
      });

      await passengerPage.getByRole('button', { name: 'Abrir' }).first().click();
      await expect(passengerPage.locator('.history-selected-route')).toContainText('Origen');
      await expect(passengerPage.locator('.history-selected-route')).toContainText('Destino');
      await expect(passengerPage.locator('.history-selected .maplibre-map')).toBeVisible({
        timeout: 10_000
      });

      await driverPage.getByRole('button', { name: 'Mis viajes' }).click();
      await expect(driverPage.getByRole('heading', { name: 'Historial reciente' })).toBeVisible({
        timeout: 10_000
      });
      await driverPage.getByRole('button', { name: 'Abrir' }).first().click();
      await expect(driverPage.getByText('Viaje finalizado', { exact: true }).first()).toBeVisible({
        timeout: 10_000
      });
      await expect(driverPage.locator('.history-selected-fare').getByText('Monto final')).toBeVisible({ timeout: 10_000 });
      await expect(driverPage.locator('.maplibre-map').first()).toBeVisible({ timeout: 10_000 });
    } finally {
      await driverContext.close();
      await passengerContext.close();
    }
  });

  test('el pasajero ve la penalidad y cancela el viaje desde el frontend', async ({ browser }) => {
    test.skip(!requireContainers || !backendReady, `Requiere contenedores activos en ${appUrl} (npm run test:e2e:containers).`);
    test.setTimeout(60_000);

    const driverContext = await browser.newContext({
      baseURL: appUrl,
      permissions: ['geolocation'],
      geolocation: { latitude: -27.4428, longitude: -58.9792 }
    });
    const passengerContext = await browser.newContext({ baseURL: appUrl });

    try {
      const driverPage = await driverContext.newPage();
      const passengerPage = await passengerContext.newPage();

      await signIn(driverPage, 'chofer.demo@appurbe.test', 'Demo1234');
      await expect(driverPage.getByRole('heading', { name: 'Tu próxima oportunidad.' })).toBeVisible({
        timeout: 10_000
      });

      const availabilitySwitch = driverPage.getByRole('switch');
      await expect(availabilitySwitch).toBeVisible({ timeout: 10_000 });
      if ((await availabilitySwitch.getAttribute('aria-checked')) !== 'true') {
        await availabilitySwitch.click();
      }
      await expect(
        driverPage.getByText('Compartiendo ubicación para recibir ofertas.')
      ).toBeVisible({ timeout: 15_000 });

      await signIn(passengerPage, 'pasajero.demo@appurbe.test', 'Demo1234');
      await expect(passengerPage.getByRole('heading', { name: /Buen día, Pasajero\./ })).toBeVisible({
        timeout: 10_000
      });

      await passengerPage.getByRole('button', { name: /Calcular estimación/ }).click();
      await expect(passengerPage.getByText('Estimación del viaje')).toBeVisible({ timeout: 10_000 });
      await passengerPage.getByRole('button', { name: /Confirmar y solicitar viaje/ }).click();

      await driverPage.getByRole('button', { name: 'Aceptar oferta' }).click({ timeout: 20_000 });
      const arrivingButton = driverPage.getByRole('button', { name: /Ya estoy en camino/ });
      await expect(arrivingButton).toBeVisible({ timeout: 10_000 });
      await arrivingButton.click();

      const cancellationPanel = passengerPage.getByRole('region', { name: 'Cancelar viaje' });
      await expect(cancellationPanel).toContainText('no se aplica penalidad económica');
      await driverPage.getByRole('button', { name: /Marcar que llegué/ }).click();
      await expect(cancellationPanel.getByText(/se aplicará una penalidad de/)).toBeVisible({
        timeout: 15_000
      });
      await expect(cancellationPanel).toContainText(/1\.000/);
      await cancellationPanel.getByLabel('Motivo').fill('Cambio de planes');
      await cancellationPanel.getByRole('button', { name: 'Cancelar viaje' }).click();

      await expect(passengerPage.getByRole('heading', { name: 'Detalle de cancelación' })).toBeVisible({
        timeout: 10_000
      });
      await expect(passengerPage.getByText('Cancelado por pasajero').first()).toBeVisible();
      await expect(passengerPage.locator('.history-cancellation')).toContainText('Cambio de planes');
      await expect(passengerPage.locator('.history-cancellation')).toContainText(/1\.000/);

      await passengerPage.getByRole('button', { name: 'Penalidades' }).click();
      await expect(passengerPage.getByRole('heading', { name: 'Mis penalidades' })).toBeVisible();
      await expect(passengerPage.getByText('Total pendiente')).toBeVisible();
      await expect(passengerPage.getByText('Pendiente').first()).toBeVisible();
      await passengerPage.getByRole('button', { name: 'Simular pago' }).click();
      await expect(passengerPage.getByText('Pagada').first()).toBeVisible();
      await expect(passengerPage.getByText('Pago simulado registrado. No se realizó ningún cargo real.')).toBeVisible();
    } finally {
      await driverContext.close();
      await passengerContext.close();
    }
  });
});
