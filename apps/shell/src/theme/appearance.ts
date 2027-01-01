import type { Theme, ThemeColors } from '@clubshell/contracts';
import { hexToRgb, isLight } from './colors.ts';

export type AppearancePreference = 'club' | 'dark' | 'light';
export type AppearanceScheme = 'dark' | 'light';
export type EzhubThemeId = 'obsidian' | 'light' | 'neon';

export const APPEARANCE_KEY = 'ezhub.shell.appearance.v1';
export const APPEARANCE_EVENT = 'ezhub:appearance-changed';

export interface ThemeKit {
  readonly id: EzhubThemeId;
  readonly scheme: AppearanceScheme;
  readonly colors: ThemeColors;
  readonly border: string;
  readonly raised: string;
  readonly hover: string;
  readonly onPrimary: string;
  readonly focus: string;
  readonly logoPath: string;
  readonly backgroundPath: string;
}

/** Exact palettes and paired local SVG/plain 4K background files from the approved EZHUB theme kit.
 * The desktop composites contain a second logo and aren't used behind the shell UI. */
export const themeKits: Readonly<Record<EzhubThemeId, ThemeKit>> = {
  obsidian: {
    id: 'obsidian', scheme: 'dark',
    colors: { bg: '#0B0D12', surface: '#141820', primary: '#9BAEFF', accent: '#9BAEFF',
      text: '#F4F6FB', muted: '#A5B0C4', success: '#6FDC9B', danger: '#FF8798' },
    border: '#30394B', raised: '#1C2230', hover: '#B8C6FF', onPrimary: '#10172A', focus: '#9BAEFF',
    logoPath: '/ezhub-theme/ezhub-obsidian.svg', backgroundPath: '/ezhub-theme/obsidian-3840x2160.png',
  },
  light: {
    id: 'light', scheme: 'light',
    colors: { bg: '#F4F7FC', surface: '#FFFFFF', primary: '#255CE5', accent: '#255CE5',
      text: '#111827', muted: '#54627A', success: '#147D48', danger: '#C33247' },
    border: '#D5DEEC', raised: '#EAF0FA', hover: '#1D4ED8', onPrimary: '#FFFFFF', focus: '#255CE5',
    logoPath: '/ezhub-theme/ezhub-light.svg', backgroundPath: '/ezhub-theme/light-3840x2160.png',
  },
  neon: {
    id: 'neon', scheme: 'dark',
    colors: { bg: '#090713', surface: '#131020', primary: '#43E8F5', accent: '#43E8F5',
      text: '#F4F3FF', muted: '#B4A9CA', success: '#71E8AD', danger: '#FF8BA7' },
    border: '#3B3057', raised: '#1C1730', hover: '#7AF2FB', onPrimary: '#071419', focus: '#43E8F5',
    logoPath: '/ezhub-theme/ezhub-neon.svg', backgroundPath: '/ezhub-theme/neon-3840x2160.png',
  },
};

export function themeKitById(value: string | undefined): ThemeKit | null {
  return value === 'obsidian' || value === 'light' || value === 'neon' ? themeKits[value] : null;
}

/** These exact bundled paths resolve in the current WebView, never via Agent filesystem or the network. */
export function isThemeKitAsset(path: string | null | undefined): boolean {
  return !!path && Object.values(themeKits).some((kit) => path === kit.logoPath || path === kit.backgroundPath);
}

let memory: AppearancePreference = 'club';

export function readAppearance(): AppearancePreference {
  try {
    const value = localStorage.getItem(APPEARANCE_KEY);
    if (value === 'club' || value === 'dark' || value === 'light') memory = value;
  } catch { /* Visual preferences work in memory if storage is unavailable. */ }
  return memory;
}

export function saveAppearance(preference: AppearancePreference): void {
  memory = preference;
  try { localStorage.setItem(APPEARANCE_KEY, preference); } catch { /* No policy or account mutation. */ }
}

// The server derives these three accent defaults from its branding theme, then sends
// only the resulting accent (not the source theme or whether it was manually chosen).
// Treat these exact legacy defaults as automatic for the new built-in kits so locally
// choosing a different built-in doesn't accidentally inherit the old theme's accent.
const LEGACY_SERVER_ACCENTS = new Set(['#9ADFFF', '#0369A1', '#F0ABFC']);

/** Resolve a visual variant without writing stored theme, branding or policy.
 * In club mode a non-default admin accent is respected; explicit quick appearance
 * choices use their complete kit palette. Unknown club themes keep their own visual assets. */
export function resolveAppearance(theme: Theme, preference: AppearancePreference, clubAccent?: string | null): { theme: Theme; scheme: AppearanceScheme; kit: ThemeKit | null; accentOverride: string | null } {
  const kit = preference === 'light' ? themeKits.light : preference === 'dark' ? themeKits.obsidian
    : theme.name === 'default' || theme.name === 'obsidian' ? themeKits.obsidian
    : themeKitById(theme.name);
  const cleanAccent = clubAccent?.trim() ?? null;
  const accentOverride = preference === 'club' && cleanAccent && hexToRgb(cleanAccent)
    && (!kit || !LEGACY_SERVER_ACCENTS.has(cleanAccent.toUpperCase())) ? cleanAccent : null;
  if (!kit) return {
    theme: accentOverride ? { ...theme, colors: { ...theme.colors, accent: accentOverride } } : theme,
    scheme: isLight(theme.colors.bg) ? 'light' : 'dark', kit: null, accentOverride,
  };
  const colors = { ...kit.colors, ...(accentOverride ? { accent: accentOverride } : {}) };
  return { theme: { ...theme, colors, radius: 12, blur: 0 }, scheme: kit.scheme, kit, accentOverride };
}
