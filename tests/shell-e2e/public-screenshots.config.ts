import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.',
  testMatch: 'public-screenshots.spec.ts',
  workers: 1,
  timeout: 120000,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:1441',
    headless: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 1441 --strictPort',
      cwd: '../../apps/shell',
      url: 'http://127.0.0.1:1441',
      env: { VITE_MOCK: '1' },
      reuseExistingServer: false,
      timeout: 120000
    },
    {
      command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 1437 --strictPort',
      cwd: '../../apps/admin',
      url: 'http://127.0.0.1:1437',
      env: { VITE_ADMIN_API: 'http://127.0.0.1:1437/api/v1', VITE_COMMERCIAL_CLUB: '0' },
      reuseExistingServer: false,
      timeout: 120000
    }
  ]
});
