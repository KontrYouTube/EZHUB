/** Private club timestamps are UTC on the server, including SQLite's timezone-less datetime('now'). */
export function logTimestamp(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  // Only accept ISO/SQLite clock values, interpreting missing offsets as UTC.
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d{1,})?)(Z|[+-]\d{2}:?\d{2})?$/i.exec(value.trim());
  if (!match) return Number.NaN;
  return Date.parse(match[1] + 'T' + match[2] + (match[3] ?? 'Z'));
}

/** Desk time is the club's time in Kazakhstan, independent of a remote operator's machine timezone. */
const clubClock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Almaty', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function formatLogTime(value: string | null | undefined): string {
  const n = logTimestamp(value);
  return Number.isFinite(n) ? clubClock.format(n) : '—';
}

/** Latest event first. Use the same ID descending tie-breaker as the server before its limit. */
export function newestFirst<T extends { id: string }>(rows: readonly T[], date: (row: T) => string | null | undefined): T[] {
  return rows.slice().sort((a, b) => {
    const ta = logTimestamp(date(a)), tb = logTimestamp(date(b));
    if (Number.isFinite(ta) && !Number.isFinite(tb)) return -1;
    if (!Number.isFinite(ta) && Number.isFinite(tb)) return 1;
    if (ta !== tb && Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
    return a.id === b.id ? 0 : a.id > b.id ? -1 : 1;
  });
}
