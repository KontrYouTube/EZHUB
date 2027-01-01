import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: '.', testMatch: /private-shell\.spec\.ts$/, workers: 1, reporter:'list', timeout:45000,
  use:{baseURL:'http://127.0.0.1:1441',headless:true,launchOptions:{executablePath:process.env.PRIVATE_CHROMIUM},viewport:{width:1366,height:768},screenshot:'off',video:'off',trace:'off'},
  webServer:{command:'node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 1441 --strictPort',cwd:'../../apps/shell',url:'http://127.0.0.1:1441',env:{VITE_MOCK:'1'},reuseExistingServer:false,timeout:120000}
});
