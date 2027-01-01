# EZHUB roadmap

This is the roadmap for EZHUB, a student-led, non-billing Windows workstation management project derived from ClubShell.

Status is intentionally separated from upstream ClubShell's historical implementation roadmap. A feature present in source is not necessarily ready for deployment.

## Phase 1 — Public source preview

- [x] Separate public-source snapshot from the live club's repository and deployment history.
- [x] Retain the MIT license and upstream attribution.
- [x] Document architecture, diploma objectives, development setup and security boundaries.
- [x] Capture reproducible client and admin screenshots using local synthetic fixtures ([successful run](https://github.com/KontrYouTube/EZHUB/actions/runs/53209491533)).
- [x] Publish the initial **source-only** prerelease ([v0.1.0-preview](https://github.com/KontrYouTube/EZHUB/releases/tag/v0.1.0-preview)).
- [ ] Verify the web UI build and automated tests from a clean checkout.

## Phase 2 — Reproducible self-hosting and resilience

- [ ] Document an independent Cloudflare Workers/D1 deployment with placeholder-only configs and migrations.
- [ ] Implement and test deployment-specific endpoint and publisher trust configuration without weakening verification.
- [ ] Validate enrollment, account roles, application management and download restrictions in disposable Windows VMs.
- [ ] Make administrator recovery work during a disconnected backend; test recovery from interrupted sessions and bad configuration.
- [ ] Reduce unnecessary heartbeat, polling and background requests; measure traffic before and after under simulated load.

## Phase 3 — Reliable administration

- [ ] Improve the workstation overview, application catalog, policy editor and usage statistics.
- [ ] Test role-based authorization, audit logs, device commands and cancellation/failure feedback.
- [ ] Verify one-click client update, consent, signed artifacts, rollback and recovery in isolation.
- [ ] Provide a reproducible Windows build, software bill of materials, dependency review and installer safety checks.

## Phase 4 — Graduation and community release

- [ ] Publish a threat model and test matrix covering kiosk escape attempts, recovery, authentication and data minimization.
- [ ] Document measured results and limitations from an isolated lab, without sharing real user data.
- [ ] Complete accessible Russian and English documentation, sample deployment guides and issue templates.
- [ ] Prepare an academically reproducible demonstration and maintain the project beyond graduation.
- [ ] Cut a stable release only after the documented acceptance criteria pass.

## Maintenance cadence

Review issues and pull requests weekly. Prefer focused, scoped changes with tests and documentation. Security-sensitive changes require a maintainer review; no changes are made merely to keep a contribution graph active. The live deployment is managed separately.
