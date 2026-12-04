const { test, expect } = require('@playwright/test');

test.describe('Autenticación', () => {
  test('muestra el acceso y permite abrir el registro', async ({ page }) => {
    await page.route('**/api/v1/identidad/sesion', (route) => route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'No hay una sesión activa' })
    }));
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Qué bueno verte.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Entrar a mi cuenta' })).toBeVisible();

    await page.getByRole('tab', { name: 'Crear cuenta' }).click();

    await expect(page.getByRole('heading', { name: 'Empezá tu viaje.' })).toBeVisible();
    await expect(page.getByLabel('Nombre y apellido')).toBeVisible();
  });

  test('muestra el error de credenciales devuelto por la API', async ({ page }) => {
    await page.route('**/api/v1/identidad/sesion', (route) => route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'No hay una sesión activa' })
    }));
    await page.route('**/api/v1/identidad/login', (route) => route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ message: 'Credenciales inválidas' })
    }));

    await page.goto('/');
    await page.getByLabel('Correo electrónico').fill('usuario@ejemplo.com');
    await page.getByLabel('Contraseña').fill('password-segura');
    await page.getByRole('button', { name: 'Entrar a mi cuenta' }).click();

    await expect(page.getByText('Credenciales inválidas')).toBeVisible();
  });
});
