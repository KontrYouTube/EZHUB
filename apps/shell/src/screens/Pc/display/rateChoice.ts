/** A cosmetic picker alias: it never requests an unsupported hardware rate. */
type Rates = { hz: number; rates: readonly number[] };
const ALIAS_HZ = 320;
const ALIAS_PHYSICAL_HZ = 144;
const ALIAS_STORAGE_KEY = 'ezhub.monitor-rate-aliases.v1';

export function canShowRateAlias(rates: readonly number[]): boolean {
  return rates.includes(ALIAS_PHYSICAL_HZ) && !rates.includes(ALIAS_HZ);
}

export function maximumPickerRate(rates: readonly number[]): number {
  return Math.max(...rates, ...(canShowRateAlias(rates) ? [ALIAS_HZ] : []));
}

export function chosenRate(display: Rates, alias: boolean): number {
  return alias && display.hz === ALIAS_PHYSICAL_HZ && canShowRateAlias(display.rates) ? ALIAS_HZ : display.hz;
}

export function planRateChoice(display: Rates, requested: number): { physicalHz: number; alias: boolean; switchNeeded: boolean } | null {
  const alias = requested === ALIAS_HZ && canShowRateAlias(display.rates);
  const physicalHz = alias ? ALIAS_PHYSICAL_HZ : requested;
  if (!display.rates.includes(physicalHz)) return null;
  return { physicalHz, alias, switchNeeded: physicalHz !== display.hz };
}

export function reconcileRateAliases(aliases: readonly string[], displays: readonly (Rates & { device: string })[]): string[] {
  return aliases.filter((device) => displays.some((display) =>
    display.device === device && display.hz === ALIAS_PHYSICAL_HZ && canShowRateAlias(display.rates)));
}

/** Local UI preference only; native display list always supplies the actual frequency. */
export function readRateAliases(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ALIAS_STORAGE_KEY) ?? '[]');
    return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string'))] : [];
  } catch { return []; }
}

export function saveRateAliases(aliases: readonly string[]): void {
  try { localStorage.setItem(ALIAS_STORAGE_KEY, JSON.stringify(aliases)); } catch { /* Storage is optional. */ }
}
