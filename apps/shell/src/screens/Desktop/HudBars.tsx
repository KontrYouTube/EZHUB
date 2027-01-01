/** Original private-club top HUD: club, PC, navigation, vitals, clock, sound and local controls. */
import { useCallback, useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { AppearanceSwitch } from '@/components/layout/AppearanceSwitch';
import { Popover } from '@/components/ui/Popover';
import { useSession } from '@/hooks/useSession';
import { formatClock, serverNow } from '@/lib/time';
import { NavBar, visibleNavItems } from '@/screens/Desktop/NavBar';
import { SignOutButton } from '@/screens/Desktop/SignOutButton';
import { GuestDownloadPolicyButton } from '@/screens/Desktop/GuestDownloadPolicyButton';
import { useAuthStore } from '@/store/auth';
import { PcBadge } from '@/screens/Pc/PcBadge';
import { PcVitals } from '@/screens/Pc/PcVitals';
import { useNotificationsStore } from '@/store/notifications';
import { selectFeatures, useSettingsStore } from '@/store/settings';
import { ClubMark } from '@/components/brand/ClubMark';
import { useClub, useScreenLook } from '@/hooks/useClub';
import { logoBox, nameClass } from '@/lib/look';

// ---------------------------------------------------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------------------------------------------------

const svgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;

const IconVolume = ({ muted }: { muted: boolean }): JSX.Element => (
  <svg {...svgProps}>
    <path d="M4 10v4h3l5 4V6L7 10H4Z" />
    {muted ? <path d="M16 9l5 6M21 9l-5 6" /> : <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" />}
  </svg>
);
// ---------------------------------------------------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------------------------------------------------

export function Clock({ format }: { format: string }): JSX.Element {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <time
      dateTime={now.toISOString()}
      aria-label={t('desktop.clock')}
      className="num-dot text-2xl leading-none text-text"
    >
      {formatClock(now, format)}
    </time>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Sound and language (one menu: both are set once per visit; the trigger shows the volume, so a glance tells it)
// ---------------------------------------------------------------------------------------------------------------------

const VOLUME_COMMIT_MS = 150;

export function SystemMenu(): JSX.Element {
  const { t } = useTranslation();
  const volume = useSettingsStore((s) => s.settings.volume);
  const muted = useSettingsStore((s) => s.settings.muted);
  const setVolume = useSettingsStore((s) => s.setVolume);
  const toggleMute = useSettingsStore((s) => s.toggleMute);
  const pushError = useNotificationsStore((s) => s.pushError);
  const [open, setOpen] = useState(false);
  const [local, setLocal] = useState(volume);
  const timer = useRef<number | null>(null);

  useEffect(() => setLocal(volume), [volume]);
  useEffect(
    () => () => {
      if (timer.current !== null) {
        window.clearTimeout(timer.current);
      }
    },
    [],
  );

  const commit = (level: number): void => {
    setLocal(level);
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
    }
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setVolume(level, false).catch((e: unknown) => pushError(e, t('desktop.volume')));
    }, VOLUME_COMMIT_MS);
  };

  const close = useCallback(() => setOpen(false), []);
  const silent = muted || volume === 0;
  // The trigger shows the level, so its name says it too.
  const level = silent ? t('settings.muted') : t('settings.volumeLevel', { level: volume });

  return (
    <Popover
      open={open}
      onClose={close}
      label={t('desktop.volume')}
      className="w-72"
      trigger={
        <Button
          variant="ghost"
          className="!gap-1.5 !px-2.5 text-muted hover:text-text"
          data-popover-trigger="true"
          aria-label={`${t('desktop.volume')}, ${level}`}
          title={t('desktop.volume')}
          aria-haspopup="dialog"
          aria-expanded={open}
          icon={<IconVolume muted={silent} />}
          onClick={() => setOpen((v) => !v)}
        >
          {silent ? null : <span className="num-dot text-base leading-none">{volume}</span>}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <span className="hud-label">{t('desktop.volume')}</span>
          <span className="num-dot text-lg leading-none text-text">{local}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={local}
          data-nav="true"
          aria-label={t('desktop.volume')}
          onChange={(e) => commit(Number(e.currentTarget.value))}
          className="focus-ring h-2 w-full cursor-pointer"
        />
        <Button
          variant="secondary"
          size="md"
          block
          icon={<IconVolume muted={!muted} />}
          onClick={() => toggleMute().catch((e: unknown) => pushError(e, t('desktop.volume')))}
        >
          {muted ? t('desktop.unmute') : t('desktop.mute')}
        </Button>
      </div>
    </Popover>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Connectivity
// ---------------------------------------------------------------------------------------------------------------------

/** A dot that only appears when something is wrong: a green "all fine" light is one more thing to look past. */
export function ConnectivityIndicator(): JSX.Element | null {
  const { t } = useTranslation();
  const agentConnected = useNotificationsStore((s) => s.agentConnected);
  const server = useNotificationsStore((s) => s.serverConnectivity);
  if (agentConnected && server === 'online') {
    return null;
  }
  const label = agentConnected ? t('desktop.serverOffline') : t('kiosk.agentDisconnected');
  return (
    <span
      role="status"
      title={label}
      aria-label={`${t('desktop.connection')}: ${label}`}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center"
    >
      <span
        aria-hidden="true"
        className={clsx('h-2 w-2 rounded-full', agentConnected ? 'bg-accent' : 'anim-live-dot bg-danger')}
      />
    </span>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Top bar
// Top bar
// ---------------------------------------------------------------------------------------------------------------------

export function TopBar(): JSX.Element {
  const { t } = useTranslation();
  const club = useClub();
  const look = useScreenLook('desktop');
  const features = useSettingsStore(selectFeatures);
  const showClock = useSettingsStore((s) => s.shellConfig?.ui.showClock ?? true);
  const clockFormat = useSettingsStore((s) => s.shellConfig?.ui.clockFormat ?? 'HH:mm');
  const { isActive } = useSession();
  const user = useAuthStore((s) => s.user);

  return (
    <div className="grid h-full w-full grid-cols-[1fr_auto_1fr] items-center gap-[var(--gap)] px-[var(--gutter)]">
      {/* Club mark + PC */}
      {/* The owner may hide the logo or the name, or size the logo (D-105); the PC line stays. */}
      <div className="flex min-w-0 items-center gap-3" data-testid="topbar-brand" data-size={look.logo.size}>
        {look.logo.show &&
          (look.logo.size === 'm' ? (
            <ClubMark className="h-6 w-6" />
          ) : (
            <ClubMark size={logoBox('desktop', look.logo.size)} />
          ))}
        <div className="min-w-0 leading-tight">
          {look.logo.name && (
            <div
              className={clsx(
                'truncate font-display font-normal tracking-tight text-text',
                nameClass('desktop', look.logo.size),
              )}
            >
              {club.name}
            </div>
          )}
          <PcBadge className={clsx(look.logo.name && 'mt-0.5')} />
        </div>
      </div>

      <NavBar className="justify-center" />

      <div className="flex items-center justify-end gap-2">
        <ConnectivityIndicator />
        {/* Many section tabs leave the right side little room: the vitals keep one reading then. */}
        <PcVitals compact={visibleNavItems(features).length > 6} />
        {showClock && <Clock format={clockFormat} />}
        <span aria-hidden="true" className="mx-2 h-6 w-px bg-text/15" />
        <AppearanceSwitch /><SystemMenu />
        {isActive && user && <GuestDownloadPolicyButton key={user.id} />}
        {isActive && <SignOutButton />}
      </div>
    </div>
  );
}
