import { useSyncExternalStore } from 'react';
import { APPEARANCE_EVENT, themeKitById, type ThemeKit } from './appearance';

const subscribe = (onChange: () => void): (() => void) => {
  window.addEventListener(APPEARANCE_EVENT, onChange);
  return () => window.removeEventListener(APPEARANCE_EVENT, onChange);
};

/** Palette, logo and background share the same effective theme selected by applyTheme().
 * A quick local toggle is not a store/theme-name change, so listen to the appearance event too. */
const snapshot = (): ThemeKit | null => themeKitById(document.documentElement.dataset.ezhubTheme);
export function useThemeKit(): ThemeKit | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
