# Local approval of kiosk-profile applications (EZHUB 1.0.46)

By default, desktop shortcuts are still display-only unless their target and source meet the existing protected-file rules. Applications such as FACEIT and TLauncher may instead install their executables under the **configured kiosk Windows user's AppData**. The owner has opted into an explicit, per-PC compatibility exception, not unrestricted execution.

Windows administrator workflow (elevated Windows PowerShell, without switching the interactive account):

```powershell
& 'C:\Program Files\ClubShell\Agent\Install\Approve-ProfileApp.ps1' -Path 'C:\Users\Player\AppData\Local\FACEIT\FACEIT-launcher.exe'
```

Inspect the exact filename/path, SHA-256 and signature printed by the helper, then type `APPROVE`. Put a normal `.lnk` to this executable in the managed desktop Applications folder, without shortcut arguments. The client re-reads the approval when displaying or launching a card. No Agent restart is needed. To revoke the exception:

```powershell
& 'C:\Program Files\ClubShell\Agent\Install\Approve-ProfileApp.ps1' -Path 'C:\Users\Player\AppData\Local\FACEIT\FACEIT-launcher.exe' -Revoke
```

Use `-List` to show local approvals. Do not approve installers, command interpreters, system utilities or temporary/download files. If a launcher updates its EXE, the new hash must be approved again. AppData dependencies and configuration can still be changed by the kiosk user, so this exception gives that standard user the opportunity to run code via an approved program. It does not confer administrator rights, does not defeat global process deny rules, and is not the same protection as an administrator-owned immutable installation. Prefer a machine-wide protected install when supported. Do not use this compatibility setting as a Windows security boundary.

No policy or approval from the web view or an unauthenticated shortcut supplies an approval. Approval data is held in the Agent's protected `secure` directory, and only administrators/System can write it. A changed executable hash, a missing file, an unsafe filename/target, or an unreadable approval store fails closed.
