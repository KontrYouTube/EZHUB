/** The private staff support transport, not public or room-based chat. */
export interface SupportMessage {
  id: string;
  direction: 'guest' | 'staff';
  text: string;
  at: string;
}
export interface SupportChatSnapshot {
  sessionId: string;
  messages: SupportMessage[];
}
export interface SupportChatScope {
  userId: string;
  sessionId: string;
}

export const SUPPORT_TEXT_MAX = 500;
export const SUPPORT_HISTORY_MAX = 50;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const prohibited = /[\u0000-\u0008\u000b-\u001f\u007f]/;

export function supportText(raw: string): string | null {
  const text = raw.trim();
  return text && text.length <= SUPPORT_TEXT_MAX && !prohibited.test(raw) ? text : null;
}

export function sameSupportScope(a: SupportChatScope, b: SupportChatScope | null): boolean {
  return !!b && a.userId === b.userId && a.sessionId === b.sessionId;
}

/** A transition cannot revive the previous panel's asynchronous work, even if a scope is restored. */
export class SupportChatGate {
  readonly controller = new AbortController();
  readonly scope: SupportChatScope;
  constructor(scope: SupportChatScope) { this.scope = { ...scope }; }
  revoke(): void { this.controller.abort(); }
  valid(current: SupportChatScope | null): boolean {
    return !this.controller.signal.aborted && sameSupportScope(this.scope, current);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reject foreign session snapshots and malformed/oversized data before anything is displayed. */
export function readSupportSnapshot(gate: SupportChatGate, current: SupportChatScope | null, value: unknown): SupportChatSnapshot | null {
  if (!gate.valid(current) || !record(value) || value.sessionId !== gate.scope.sessionId ||
      !Array.isArray(value.messages) || value.messages.length > SUPPORT_HISTORY_MAX) return null;
  const messages: SupportMessage[] = [];
  const ids = new Set<string>();
  for (const m of value.messages) {
    if (!record(m) || typeof m.id !== 'string' || !uuid.test(m.id) || ids.has(m.id.toLowerCase()) ||
        (m.direction !== 'guest' && m.direction !== 'staff') || typeof m.text !== 'string' || supportText(m.text) !== m.text ||
        typeof m.at !== 'string' || !Number.isFinite(Date.parse(m.at))) return null;
    ids.add(m.id.toLowerCase());
    messages.push({id:m.id,direction:m.direction,text:m.text,at:m.at});
  }
  return {sessionId:gate.scope.sessionId,messages};
}

export function supportAttempt(text: string, previous: { id: string; text: string } | null, nextId: () => string): { id: string; text: string } {
  return previous?.text === text ? previous : { id: nextId(), text };
}

/** Session-local tracking: only staff message IDs, never message bodies or cross-session storage. */
export class SupportUnreadTracker {
  private current = new Set<string>();
  private read = new Set<string>();
  observe(messages: readonly SupportMessage[], panelOpen: boolean): { unread: number; newUnread: number } {
    const latest = new Set(messages.filter(m => m.direction === 'staff').map(m => m.id.toLowerCase()));
    let newUnread = 0;
    const read = new Set<string>();
    for (const id of latest) {
      if (panelOpen || this.read.has(id)) read.add(id);
      else if (!this.current.has(id)) newUnread++;
    }
    this.current = latest; // bounded to the server's 50-message snapshot
    this.read = read;
    return { unread: latest.size - read.size, newUnread };
  }
}

/** Closed chat uses a bounded quick-reply window, then an idle poll.
 * A repeated snapshot cannot prolong the fast window. State is session-local. */
export class SupportClosedPoll {
  private lastMessageId: string | null = null;
  private fastUntil = 0;
  private warmUntil = 0;
  private failures = 0;

  observe(messages: readonly SupportMessage[], now: number): number {
    this.failures = 0;
    const last = messages.at(-1);
    if (!last) {
      this.fastUntil = this.warmUntil = 0;
      return 60_000;
    }
    const id = last.id.toLowerCase();
    if (id !== this.lastMessageId) {
      this.lastMessageId = id;
      this.fastUntil = last.direction === 'guest' ? now + 120_000 : 0;
      this.warmUntil = now + (last.direction === 'guest' ? 300_000 : 120_000);
    }
    if (now < this.fastUntil) return 4_000;
    if (now < this.warmUntil) return 15_000;
    return 60_000;
  }

  failureDelay(): number {
    this.failures = Math.min(this.failures + 1, 4);
    return Math.min(60_000 * 2 ** (this.failures - 1), 300_000);
  }
}
