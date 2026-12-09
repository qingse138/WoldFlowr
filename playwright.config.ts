import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4317/#/',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'npm run build && npx vite preview --port 4317 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4317',
    reuseExistingServer: false,
    timeout: 120_000,
  },
  projects: [
    {
      name: 'webkit',
      testMatch: /phase[12]-ui\.spec\.ts/,
      use: {
        ...devices['iPhone 13'],
        deviceScaleFactor: 2,
        // Keep page.route dictionary fixtures deterministic. The PWA suite runs real workers.
        serviceWorkers: 'block',
      },
    },
    {
      name: 'edge-full',
      testMatch: /full-dict\.spec\.ts/,
      use: {
        channel: 'msedge',
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
      },
    },
  ],
});
