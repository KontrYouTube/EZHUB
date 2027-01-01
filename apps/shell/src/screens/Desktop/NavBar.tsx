/**
 * Section tabs of the top HUD bar, the way a game's pause menu lays them out: `LB` · labels · `RB`. One `NavLink`
 * per feature-enabled screen, the active one underlined by an accent bar that slides between tabs, a chat unread
 * count. Gamepad LB/RB (and the two keycaps, by click) cycle the routes unless a tab list is on screen (Tabs owns
 * LB/RB then); B/Escape go home.
 */
import { useCallback, useMemo } from 'react';
import clsx from 'clsx';
import { motion, type Transition } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import type { ShellFeatures } from '@clubshell/contracts';
import { useGamepad, useGamepadConnected } from '@/hooks/useGamepad';
import { press } from '@/lib/sound';
import { privateNavItems } from '@/lib/privateClub';
import { selectFeatures, useSettingsStore } from '@/store/settings';
import { useMotion } from '@/lib/motion';

// ---------------------------------------------------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------------------------------------------------

export interface NavItemDef {
  key: 'home' | 'games';
  to: string;
  /** Feature toggle that hides the item when off. */
  feature?: keyof ShellFeatures;
}

export const NAV_ITEMS: readonly NavItemDef[] = privateNavItems;

/** Items visible under the current feature toggles. */
export function visibleNavItems(features: ShellFeatures): NavItemDef[] {
  return NAV_ITEMS.filter((i) => !i.feature || features[i.feature]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Nav bar
// ---------------------------------------------------------------------------------------------------------------------

export function NavBar({ className }: { className?: string }): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const features = useSettingsStore(selectFeatures);
  const defaultRoute = '/home';
  const items = useMemo(() => visibleNavItems(features), [features]);

  const currentIndex = items.findIndex((i) => location.pathname === i.to || location.pathname.startsWith(`${i.to}/`));

  const cycle = useCallback(
    (dir: 'prev' | 'next') => {
      // ponytail: Tabs owns LB/RB when a tab list is on screen; DOM check beats a shared registry.
      if (document.querySelector('#main [role="tablist"], [role="dialog"]')) {
        return;
      }
      if (items.length === 0) {
        return;
      }
      const from = currentIndex < 0 ? 0 : currentIndex;
      const next = items[(from + (dir === 'next' ? 1 : -1) + items.length) % items.length];
      if (next) {
        press();
        navigate(next.to);
      }
    },
    [items, currentIndex, navigate],
  );

  const goHome = useCallback(() => {
    if (location.pathname !== defaultRoute && !document.querySelector('[role="dialog"]')) {
      navigate(defaultRoute);
    }
  }, [location.pathname, defaultRoute, navigate]);

  useGamepad({ onTab: cycle, onBack: goHome });
  // The LB / RB keycaps only with a controller connected: a mouse player switches sections by the tabs themselves.
  const pad = useGamepadConnected();

  return (
    <nav aria-label={t('common.menu')} className={clsx('flex min-w-0 items-center gap-3', className)}>
      {pad && <Keycap label="LB" title={t('desktop.prevSection')} onClick={() => cycle('prev')} />}
      <ul role="list" className="ez-nav-tabs flex min-w-0 items-center">
        {items.map((item) => {
          const label = item.key === 'games' ? t('apps.title') : t(`desktop.nav.${item.key}`);
          return (
            <li key={item.key} className="shrink-0">
              <NavLink
                to={item.to}
                data-nav="true"
                aria-label={label}
                className={({ isActive }) =>
                  clsx(
                    // Padding tightens towards 1366 px, where nine tabs otherwise cut the club name in the bar short.
                    'focus-ring relative isolate flex h-11 items-center gap-1.5 rounded-sm px-[clamp(0.45rem,calc(1.6vw_-_13px),1rem)] font-display text-sm font-medium tracking-normal transition-colors duration-[var(--dur-fast)]',
                    isActive
                      ? 'text-text'
                      : 'text-muted hover:text-text',
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="whitespace-nowrap">{label}</span>
                    {isActive && <ActiveBar />}
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
      {pad && <Keycap label="RB" title={t('desktop.nextSection')} onClick={() => cycle('next')} />}
    </nav>
  );
}

/**
 * Accent bar under the active tab, lit from below like a game menu's selected section; bar and light slide to the
 * next tab together instead of jumping.
 */
function ActiveBar(): JSX.Element {
  const animations = useMotion();
  const transition: Transition = animations ? { type: 'spring', stiffness: 520, damping: 44 } : { duration: 0 };
  return (
    <>
      <motion.span
        layoutId="nav-active-light"
        aria-hidden="true"
        className="ez-nav-selection pointer-events-none absolute inset-1 -z-10 rounded-md"
        transition={transition}
      />

    </>
  );
}

/** A controller shoulder-button keycap; clicking it does what the button does. */
export function Keycap({ label, title, onClick }: { label: string; title: string; onClick?: () => void }): JSX.Element {
  return (
    <button
      type="button"
      data-nav="true"
      aria-label={title}
      title={title}
      onClick={onClick}
      className="focus-ring inline-flex h-7 min-w-[2.4rem] shrink-0 items-center justify-center rounded-md border border-text/20 bg-text/[0.03] px-2 font-mono text-[0.65rem] font-medium text-muted shadow-[inset_0_-2px_0_rgb(var(--c-text)/0.08)] transition-colors duration-[var(--dur-fast)] hover:border-accent/60 hover:text-accent"
    >
      {label}
    </button>
  );
}
