/** Russian-only console. Keep the original translation API for call-site compatibility. */
export type Lang = 'ru' | 'uz' | 'en';
export const LANGS: readonly Lang[] = ['ru'];
export function setLang(_next: Lang): void {
  if (typeof document !== 'undefined') document.documentElement.lang = 'ru';
}
export function useLang(): Lang { return 'ru'; }
export function t(ru: string, vars?: Record<string, string | number>): string {
  let out = ru.slice(ru.indexOf('|') + 1);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  }
  return out;
}
export function inLang<T>(_l: Lang, fn: () => T): T { return fn(); }
export function currentLang(): Lang { return 'ru'; }
export function dateLocale(): string { return 'ru-RU'; }
