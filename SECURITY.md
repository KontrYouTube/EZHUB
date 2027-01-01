# Security policy

EZHUB is an early research and development project with privileged Windows components. It is not a guarantee of workstation isolation. Do not use it as the sole security boundary.

## Reporting vulnerabilities

Use GitHub's private vulnerability reporting feature if available, or contact the maintainer privately through GitHub. Do not publish exploit details, credentials, or real workstation data in a public issue. Include the affected commit, expected and actual behavior, a safe reproduction using synthetic accounts, and suggested remediation if known.

## Development boundaries

- Use a disposable VM, a separate administrator account, and a recovery path.
- Create your own server environment, secrets, device identities, and signing keys.
- Do not use test fixtures as credentials outside isolated local tests.
- Do not deploy example configuration unchanged.
- Production signing and device enrollment are deliberately separate from this source preview.
