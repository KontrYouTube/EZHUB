import { copyFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import base from './vite.config';

// This is the same admin UI as the normal Vite build, with one entry point
// and separate output. Refuse localhost/plain HTTP to prevent publishing
// a production bundle that points to the operator's private pilot.
const apiBase = process.env.VITE_ADMIN_API;
if (!apiBase) throw new Error('VITE_ADMIN_API must be the HTTPS Tunnel API base (including /api/v1).');
const api = new URL(apiBase);
if (api.protocol !== 'https:' || api.username || api.password || api.search || api.hash ||
    api.pathname !== '/api/v1' || api.hostname === 'localhost' || api.hostname.endsWith('.localhost') ||
    api.hostname === '127.0.0.1' || api.hostname === '[::1]' || api.hostname.endsWith('.invalid')) {
  throw new Error('VITE_ADMIN_API must be a public HTTPS hostname with exact /api/v1 path (no credentials/query).');
}
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  ...base,
  plugins: [
    ...(base.plugins ?? []),
    {
      name: 'clubshell-cloudflare-static-headers',
      apply: 'build',
      closeBundle() {
        copyFileSync(here('../../server/cloudflare/_headers'), here('../../artifacts/cloudflare-admin/_headers'));
      },
    },
  ],
  build: {
    ...base.build,
    outDir: here('../../artifacts/cloudflare-admin'),
    emptyOutDir: true,
    rollupOptions: {
      ...base.build?.rollupOptions,
      // Never publish the multi-club platform administration page.
      input: { main: here('./index.html') },
    },
  },
});
