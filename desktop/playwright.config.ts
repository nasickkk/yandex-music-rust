import { defineConfig } from '@playwright/test';
const baseURL = 'http://127.0.0.1:1420';
export default defineConfig({
  testDir: './tests',
  timeout: 120_000,
  expect: { timeout: 12000 },
  workers: 1,
  use: {
    baseURL,
    viewport: { width: 1200, height: 800 },
    launchOptions: { executablePath: process.env.CHROMIUM_PATH },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 1420 --strictPort',
    url: baseURL,
    reuseExistingServer: true,
  },
});
