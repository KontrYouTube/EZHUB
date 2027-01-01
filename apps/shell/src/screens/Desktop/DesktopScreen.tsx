/** Home: original animated game hero, private club controls, running games, favourites, PC settings and club banners. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import type { App } from '@clubshell/contracts';
import { useResolvedAsset } from '@/components/media/GameArtwork';
import { Button } from '@/components/ui/Button';
import { FavoriteButton } from '@/components/ui/FavoriteButton';
import { Skeleton } from '@/components/ui/Skeleton';
import { useClub } from '@/hooks/useClub';
import { parseFavoriteKey, resolveFavorites } from '@/lib/favorites';
import { log } from '@/lib/logger';
import { api } from '@/lib/tauri';
import { AppTile, useAppLaunch } from '@/screens/Apps/AppTile';
import { HomeHero } from '@/screens/Desktop/HomeHero';
import { ClubActions } from '@/screens/Desktop/ClubActions';
import { RunningStrip } from '@/screens/Desktop/RunningStrip';
import { GameCard } from '@/screens/Games/GameCard';
import { LaunchOverlay, launchGame } from '@/screens/Games/LaunchOverlay';
import { THIS_PC_ID, type HomeFocusState } from '@/screens/Pc/PcBadge';
import { ThisPcSection } from '@/screens/Pc/ThisPcSection';
import { useGamesStore } from '@/store/games';
import { selectAccountPrefs, selectFavorites, useSettingsStore } from '@/store/settings';
import { useMotion } from '@/lib/motion';

// ---------------------------------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------------------------------

interface SectionProps {
  title: string;
  action?: { label: string; onClick: () => void };
  children: ReactNode;
  className?: string;
  index?: number;
}

function Section({ title, action, children, className, index = 0 }: SectionProps): JSX.Element {
  const animations = useMotion();
  return (
    <motion.section
      aria-label={title}
      className={clsx('flex min-w-0 flex-col', className)}
      initial={animations ? { opacity: 0, y: 7 } : false}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: animations ? 0.25 : 0, delay: animations ? index * 0.04 : 0, ease: 'easeOut' }}
    >
      <div className="mb-3 flex h-11 items-center justify-between gap-4">
        <h2 className="font-display text-base font-normal tracking-tight text-text">{title}</h2>
        {action && (
          <Button variant="ghost" size="md" className="text-muted hover:text-text" onClick={action.onClick}>
            {action.label}
          </Button>
        )}
      </div>
      {children}
    </motion.section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Promo strip
// ---------------------------------------------------------------------------------------------------------------------

function PromoImage({ url, alt }: { url: string; alt?: string }): JSX.Element {
  const { t } = useTranslation();
  const { url: resolved } = useResolvedAsset(url);
  return resolved ? (
    <img
      src={resolved}
      alt={alt ?? t('idle.ads')}
      draggable={false}
      className="absolute inset-0 h-full w-full object-cover"
    />
  ) : (
    <Skeleton variant="rect" className="absolute inset-0 h-full w-full rounded-none" />
  );
}

interface PromoItem {
  url: string;
  title: string | null;
  durationSec?: number | null;
}

export function PromoStrip({ index }: { index: number }): JSX.Element | null {
  const { t } = useTranslation();
  const ads = useSettingsStore((s) => s.shellConfig?.ads ?? null);
  const { banners } = useClub();
  const animations = useMotion();
  // The owner's banners from the admin console come first, captioned; then the stills of the ads playlist.
  const items = useMemo<PromoItem[]>(
    () => [
      ...banners.map((b) => ({ url: b.imageUrl, title: b.title || null, durationSec: 8 })),
      ...(ads?.enabled
        ? ads.playlist
            .filter((p) => p.type === 'image')
            .map((p) => ({ url: p.url, title: null, durationSec: p.durationSec }))
        : []),
    ],
    [ads, banners],
  );
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    if (items.length < 2) {
      return undefined;
    }
    const current = items[idx % items.length];
    const id = setTimeout(() => setIdx((i) => (i + 1) % items.length), Math.max(3, current?.durationSec ?? 8) * 1000);
    return () => clearTimeout(id);
  }, [idx, items]);

  if (items.length === 0) {
    return null;
  }

  const current = items[idx % Math.max(1, items.length)];

  return (
    <Section title={t('desktop.promo')} index={index}>
      {current ? (
        <div className="relative aspect-[6/1] w-full overflow-hidden rounded-xl">
          <AnimatePresence initial={false}>
            <motion.div
              key={current.url}
              className="absolute inset-0"
              initial={animations ? { opacity: 0, y: 7 } : false}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: animations ? 0.5 : 0 }}
            >
              <PromoImage url={current.url} alt={current.title ?? undefined} />
              {current.title && (
                <>
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-[linear-gradient(90deg,rgb(var(--c-bg)/0.75)_0%,rgb(var(--c-bg)/0.2)_45%,transparent_70%)]"
                  />
                  <p className="absolute bottom-4 left-5 max-w-[60%] truncate font-display text-[length:var(--fs-xl)] font-light tracking-tight text-text">
                    {current.title}
                  </p>
                </>
              )}
            </motion.div>
          </AnimatePresence>
          {items.length > 1 && (
            <span className="absolute bottom-3 right-4 rounded-full bg-bg/70 px-3 py-1 text-xs text-muted">
              {t('idle.adOf', { index: (idx % items.length) + 1, total: items.length })}
            </span>
          )}
        </div>
      ) : null}
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Favourites
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The member's starred games and apps (D-86), newest first, as the library shows them: a game card opens its page and
 * its play disc launches, an app tile opens the app. Hidden without an account or while nothing here is starred; the
 * apps list is read only when an app is among them.
 */
export function FavoritesRow({ index }: { index: number }): JSX.Element | null {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const account = useSettingsStore(selectAccountPrefs);
  const keys = useSettingsStore(selectFavorites);
  const appsOn = useSettingsStore((s) => s.features.apps);
  const byId = useGamesStore((s) => s.byId);
  const running = useGamesStore((s) => s.running);
  const { launchingId, launch } = useAppLaunch();
  const [apps, setApps] = useState<App[]>([]);
  const wantsApps = appsOn && keys.some((k) => parseFavoriteKey(k)?.kind === 'app');

  useEffect(() => {
    if (!wantsApps) {
      return undefined;
    }
    let active = true;
    api.apps.list().then(
      (list) => active && setApps(list),
      (e: unknown) => log.warn('favourites: apps list failed', e),
    );
    return () => {
      active = false;
    };
  }, [wantsApps]);

  const items = useMemo(
    () => resolveFavorites(keys, Array.from(byId.values()), wantsApps ? apps : []),
    [keys, byId, apps, wantsApps],
  );
  const runningIds = useMemo(() => new Set(running.map((r) => r.gameId)), [running]);

  if (!account || items.length === 0) {
    return null;
  }

  return (
    <Section title={t('favorites.title')} index={index}>
      <ul role="list" className="-mx-1 flex items-start gap-[var(--gap)] overflow-x-auto px-1 pb-2">
        {items.map((item) => (
          <li key={item.key} className="group/fav relative w-[clamp(150px,10vw,200px)] shrink-0">
            {item.kind === 'game' ? (
              <>
                <GameCard
                  game={item.game}
                  running={runningIds.has(item.game.id)}
                  onActivate={(g) => navigate(`/games/${g.id}`)}
                  onLaunch={(g) => void launchGame(g.id)}
                />
                <FavoriteButton
                  kind="game"
                  id={item.game.id}
                  title={item.game.title}
                  pointerOnly
                  className="absolute right-3 top-[4.25rem]"
                />
              </>
            ) : (
              <>
                <AppTile
                  app={item.app}
                  onLaunch={(a) => void launch(a)}
                  launching={launchingId === item.app.id}
                  disabled={launchingId !== null && launchingId !== item.app.id}
                />
                <FavoriteButton kind="app" id={item.app.id} title={item.app.title} className="absolute right-3 top-3" />
              </>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------------------------------------------------

export default function DesktopScreen(): JSX.Element {
  const animations = useMotion();
  const location = useLocation();
  const navigate = useNavigate();
  const focusPc = (location.state as HomeFocusState | null)?.focus === THIS_PC_ID;

  // Sent here by the top bar's PC line (or the profile's pointer): show the PC block and put focus in it, then drop
  // the request so going back to Home later starts at the hero again.
  useEffect(() => {
    const section = focusPc ? document.getElementById(THIS_PC_ID) : null;
    if (!section) {
      return;
    }
    section.scrollIntoView({ block: 'start', behavior: animations ? 'smooth' : 'auto' });
    section.querySelector<HTMLElement>('[data-nav]')?.focus({ preventScroll: true });
    navigate('.', { replace: true, state: null });
  }, [focusPc, animations, navigate]);

  return (
    <div className="flex w-full flex-col gap-[calc(var(--gap)*2)]">
      <ThisPcSection />
      <ClubActions />
      <RunningStrip />
      <FavoritesRow index={0} />
      <PromoStrip index={4} />
      <LaunchOverlay />
    </div>
  );
}
