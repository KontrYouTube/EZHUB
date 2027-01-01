import './theme.css';
import { createContext, useLayoutEffect, useState } from 'react';
import { MoonIcon, SunIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';

export const EzHubUi = createContext(false);
const storageKey = 'ezhub.admin.theme.v2';

function readTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch { /* Storage can be unavailable in private browsing. */ }
  return 'dark';
}

export function useEzHubTheme() {
  const [theme, setTheme] = useState(readTheme);
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.ezhubTheme = theme;
    root.classList.toggle('dark', theme === 'dark');
    return () => {
      delete root.dataset.ezhubTheme;
      root.classList.remove('dark');
    };
  }, [theme]);
  function toggle() {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    try { localStorage.setItem(storageKey, next); } catch { /* Theme still applies in this tab. */ }
  }
  return { theme, toggle };
}

export type EzHubTheme = ReturnType<typeof useEzHubTheme>;

export function ThemeButton({ theme, toggle }: EzHubTheme) {
  const label = theme === 'light' ? 'Включить тёмную тему' : 'Включить светлую тему';
  return <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} onClick={toggle}>
    {theme === 'light' ? <MoonIcon /> : <SunIcon />}
  </Button>;
}
