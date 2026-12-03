const { defineConfig } = require('@playwright/test');

process.env.E2E_REQUIRE_CONTAINERS = '1';

module.exports = defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  use: {
    baseURL: process.env.APP_URL || 'http://127.0.0.1:3000'
  }
});
