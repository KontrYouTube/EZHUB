# EZHUB UI screenshots

Captured at 1440 × 900 from the source's actual React interfaces using Playwright and isolated local fixture data. No real club, users, device addresses, enrollment secrets or production endpoints are used. Displayed versions, hardware, connectivity and dates are mock values and do not certify deployment behavior. Some inherited interface modules are still present in this public preview.

## Client

- [Sign-in](client-login.png)
- [Home and workstation settings](client-home.png)
- [Applications](client-applications.png)

## Administration

- [Sign-in](admin-login.png)
- [Overview](admin-overview.png)
- [Workstations](admin-devices.png)

## Reproduce

From a clean checkout with Node.js 22 and pnpm 9.9.0:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium
pnpm exec playwright test --config tests/shell-e2e/public-screenshots.config.ts
```

This starts temporary loopback-only development servers and runs browser UI tests using synthetic fixtures. It does not install a Windows agent or connect to an actual deployment. Automated rendering is also available via [GitHub Actions](https://github.com/KontrYouTube/EZHUB/actions/workflows/public-demo-screenshots.yml). The first capture succeeded in [run #1](https://github.com/KontrYouTube/EZHUB/actions/runs/53209491533).
