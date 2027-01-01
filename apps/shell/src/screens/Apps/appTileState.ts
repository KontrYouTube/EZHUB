/** Installation and policy checks are independent, so a missing application can have its own visible state. */
export function appTileState(app: { exePath: string; allowed: boolean }): 'missing' | 'blocked' | 'ready' {
  if (!app.allowed) return 'blocked';
  return app.exePath.trim() ? 'ready' : 'missing';
}

/** Never interpret an arbitrary agent string as an i18n key or an authorization. */
export function appBlockedReasonKey(reason?: string | null): 'apps.notAllowed' | 'apps.localApprovalRequired' | 'apps.untrustedShortcut' | 'apps.unsafeInstall' | 'apps.protectedInstallRequired' {
  switch (reason) {
    case 'localApprovalRequired': return 'apps.localApprovalRequired';
    case 'untrustedShortcut': return 'apps.untrustedShortcut';
    case 'unsafeInstall': return 'apps.unsafeInstall';
    case 'protectedInstallRequired': return 'apps.protectedInstallRequired';
    default: return 'apps.notAllowed';
  }
}
