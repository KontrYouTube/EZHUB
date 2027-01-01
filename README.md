# EZHUB

**Open-source Windows kiosk and endpoint management for shared computers.**

EZHUB is a student-led project for gaming centers, educational computer labs, and other shared Windows workstations. It combines a customizable kiosk shell, a Windows service, and a central administration console with a self-hostable backend.

The project is being developed as a cybersecurity graduation diploma project at Astana Polytechnic College in Kazakhstan. Its objective is to make practical endpoint security and centralized administration accessible to small organizations.

## What it does

- A Windows kiosk shell for approved applications and games.
- Administrator and player roles, account management, and managed workstation enrollment.
- Configurable Windows policies and application/download controls.
- Administration dashboard with connected PC status, activity records and remote management.
- Signed update architecture and offline-aware client behavior.
- Cloudflare Workers, D1 and Durable Objects backend, plus local development tooling.

This is an early public source preview of a development snapshot (Windows client 1.1.7 candidate), not the current production distribution. It is not a production-ready security product. Test workstation policies in a disposable Windows VM with a separate administrator account and a recovery plan. Do not install on your main workstation without understanding the restrictions. Commercial ClubShell modules may remain in the inherited codebase; EZHUB focuses on non-billing deployments.

## Screenshots

These 1440×900 screenshots were captured by Playwright from the actual web interfaces, with synthetic accounts, hardware and workstation data. They demonstrate the public development snapshot, not the live club or a validated Windows installation. Version numbers and connection states displayed by the mocks are illustrative.

| Windows kiosk — home | Administration — overview |
| --- | --- |
| ![Kiosk home](docs/screenshots/client-home.png) | ![Admin overview](docs/screenshots/admin-overview.png) |

[View all six screenshots and reproduction instructions](docs/screenshots/README.md).

## Architecture

| Component | Location | Technology |
| --- | --- | --- |
| Kiosk UI | `apps/shell` | React, TypeScript, Tauri / Rust |
| Administration UI | `apps/admin` | React, TypeScript |
| Windows service | `src/ClubShell.Agent` | C# / .NET |
| Cloud backend | `server/cloudflare-worker` | TypeScript, Cloudflare Workers, D1, Durable Objects |
| Legacy/self-hosted backend | `server` | ASP.NET Core, PostgreSQL |
| Protocol and shared code | `packages`, `crates`, `src/ClubShell.Contracts` | TypeScript, Rust, C# |
| Tests | `tests`, backend test directories | xUnit, Node, Playwright |

## Start developing

See [local development](docs/OPEN_SOURCE_DEVELOPMENT.md). Public source uses example infrastructure identifiers only; configure your own environment. The initial source preview has not been validated as a complete self-hosted Windows installer, and production deployment, release signing and installation are not configured.

## Development roadmap

See the [EZHUB roadmap](ROADMAP.md) and [changelog](CHANGELOG.md). The inherited ClubShell roadmap is historical reference, not EZHUB's delivery status.

## Graduation project

See [academic objectives and evaluation plan](docs/DIPLOMA.md).

## Contribute

Read [CONTRIBUTING.md](CONTRIBUTING.md). Please report security vulnerabilities privately, as described in [SECURITY.md](SECURITY.md).

## License and attribution

MIT licensed. EZHUB is derived from [ClubShell](https://github.com/Nightcall7442/club-shell), with its original copyright and MIT license retained. The administration UI also incorporates Shadcn Dashboard; see [third-party notices](THIRD_PARTY_NOTICES.md).

EZHUB is a separate project, not an official release of its upstream dependencies. No live club infrastructure, production credentials, signed installers or private project history are distributed here.
