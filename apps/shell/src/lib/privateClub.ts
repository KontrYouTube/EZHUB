/** Fixed player navigation for the private club. Legacy commercial routes are not registered. */
export const privateNavItems = [
  { key: 'home', to: '/home' },
  { key: 'games', to: '/games' },
] as const;

/** This changes only the label; the native command re-authenticates the administrator. */
export function adminDesktopLabelKey(
  role: string | null | undefined,
): 'privateClub.exitDesktop' | 'privateClub.adminSignIn' {
  return role === 'admin' ? 'privateClub.exitDesktop' : 'privateClub.adminSignIn';
}

/** A free session is a regular authenticated, unlocked session, not a frontend bypass. */
export function isPrivateSessionReady(
  hasUser: boolean,
  hasSession: boolean,
  locked: boolean,
  pcReady: boolean,
): boolean {
  return hasUser && hasSession && !locked && pcReady;
}
/** Server's three-state link plus the local Shell-Agent connection. Unknown never means online. */
export type ClubLinkState = 'online' | 'reconnecting' | 'offline';
export type LocalAgentLink = 'connected' | 'connecting' | 'disconnected' | null;

export function classifyClubStatus(agent: LocalAgentLink, server: ClubLinkState | null): ClubLinkState {
  if (agent === 'disconnected') return 'offline';
  if (agent === 'connecting' || !server || agent === null) return 'reconnecting';
  return server;
}

/** Display metadata only. The native broker validates the URL, destination and exact approval again. */
export function parseDownloadDraft(
  url: string,
  suppliedName: string,
): { host: string; fileName: string; extension: string } | null {
  try {
    const parsed = new URL(url.trim());
    if (
      !['http:', 'https:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname ||
      (parsed.port && !['80', '443'].includes(parsed.port))
    )
      return null;
    const fileName = suppliedName.trim() || decodeURIComponent(parsed.pathname.split('/').pop() || '');
    if (
      !fileName ||
      fileName === '.' ||
      fileName === '..' ||
      fileName.length > 200 ||
      /[<>:"/\\|?*\x00-\x1f]/.test(fileName) ||
      /[. ]$/.test(fileName)
    )
      return null;
    const dot = fileName.lastIndexOf('.');
    return { host: parsed.host, fileName, extension: dot > 0 ? fileName.slice(dot).toLowerCase() : '' };
  } catch {
    return null;
  }
}

export function downloadDeadlineSeconds(expiresAt: string, now: number): number | null {
  const deadline = Date.parse(expiresAt);
  return Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now) / 1000)) : null;
}

export function isDownloadTerminal(status: string): boolean {
  return ['rejected', 'denied', 'expired', 'cancelled', 'completed', 'failed'].includes(status);
}

/** Installed component metadata only; never show a queued update as installed. */
export function formatInstalledVersion(agent?: string, shell?: string): string {
  const valid = (value?: string) => value && /^\d+\.\d+\.\d+$/.test(value) && value !== '0.0.0';
  if (!valid(shell)) return valid(agent) ? `Agent ${agent}` : '-';
  return valid(agent) && agent !== shell ? `v${shell} / Agent ${agent}` : `v${shell}`;
}
