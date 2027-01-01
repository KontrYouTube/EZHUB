# Local development

Use Node.js 22.19 or newer, pnpm 9 or newer, and the .NET / Rust toolchains specified by the repository. The Windows service and native kiosk require Windows and appropriate build tools.

For web UI development, install dependencies from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm mock
```

In a separate terminal, launch the shell UI in mock mode:

```sh
VITE_MOCK=1 pnpm --filter @clubshell/shell dev
```

For the admin UI, use `pnpm admin`. Mock mode is for synthetic local data only. The inherited mock may expose features outside EZHUB's current scope.

Worker tests:

```sh
cd server/cloudflare-worker
npm ci
npm run typecheck
npm test
```

For independent cloud deployments, provision your own D1 database and Durable Objects, set hostnames, secrets and authentication configuration explicitly, and review migrations. Example configuration must never be deployed unchanged. Windows signed updates require independently generated signing keys and an explicitly configured origin; the production publisher and installation package are not distributed.

This initial source preview has not passed a full Windows build or self-hosting acceptance test. Do not deploy to production or enable kiosk policies on a personal workstation.

### Update trust in the source preview

The example client hard-pins the non-routable `device.example.invalid` origin in `src/ClubShell.Core/Updates/PrivateReleaseTrust.cs`, `src/ClubShell.Core/Http/ServerClient.cs`, and `src/ClubShell.Core/Realtime/RealtimeClient.cs`. The repository contains separate sample public keys with no retained private counterpart. To ship your own releases, review the origin pin, generate and protect independent publisher keys, update the compiled trust anchors and fingerprints together, and validate the signed-update and recovery tests. Never bypass signature verification or reuse live club settings. The legacy home-release installer source is not ready for deployment.
