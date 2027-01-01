# Reproducible screenshots

Screenshots are rendered from the actual browser UI in the repository, not Figma images or mockup art. The Playwright fixture uses only local synthetic accounts and devices; external network requests are blocked during capture.

From a clean checkout:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm exec playwright test --config tests/shell-e2e/public-screenshots.config.ts
```

Expected files: `docs/screenshots/client-login.png`, `client-home.png`, `client-applications.png`, `admin-login.png`, `admin-overview.png`, `admin-devices.png`.

The images demonstrate the web UI only, not real club devices or a validated Windows installation. Do not capture live production data.
