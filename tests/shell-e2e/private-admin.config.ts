import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: /private-admin.*\.spec\.ts$/,
  workers: 1,
  timeout: 35_000,
  use: {
    baseURL: 'http://127.0.0.1:1437',
    channel: 'msedge',
    headless: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 1437 --strictPort',
    cwd: '../../apps/admin',
    url: 'http://127.0.0.1:1437',
    env: { VITE_ADMIN_API: 'http://127.0.0.1:1437/api/v1', VITE_COMMERCIAL_CLUB: '0' },
    reuseExistingServer: false,
  },
});
