import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { motion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import type { PcReadiness, Session } from '@clubshell/contracts';
import { Background } from '@/components/layout/Background';
import { NotificationCenter } from '@/components/layout/NotificationCenter';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { Spinner } from '@/components/ui/Spinner';
import { Tabs, type TabItem } from '@/components/ui/Tabs';
import { useGamepad } from '@/hooks/useGamepad';
import { useIdle } from '@/hooks/useIdle';
import { useSession } from '@/hooks/useSession';
import { isPrivateSessionReady } from '@/lib/privateClub';
import { trackScreen } from '@/lib/analytics';
import { errorDetails, errorReason } from '@/lib/errorText';
import { api, toShellApiError } from '@/lib/tauri';
import { formatClock } from '@/lib/time';
import { selectPcReady, useAuthStore } from '@/store/auth';
import { describeError, useNotificationsStore } from '@/store/notifications';
import { useGamesStore } from '@/store/games';
import { useSessionStore } from '@/store/session';
import { selectFeature, useSettingsStore } from '@/store/settings';
import { useMotion } from '@/lib/motion';
import { AppearanceSwitch } from '@/components/layout/AppearanceSwitch';
import { AdsCarousel } from '@/screens/Idle/AdsCarousel';
import { ClubBrand } from '@/components/brand/ClubBrand';
import { useScreenLook, useTintStyle } from '@/hooks/useClub';
import { veil } from '@/lib/look';
import { LoginForm, loginErrorMessage } from './LoginForm';
import { PowerButtons } from './PowerButtons';

// ---------------------------------------------------------------------------------------------------------------------
// Small shared pieces (also used by the idle screen)
// ---------------------------------------------------------------------------------------------------------------------

export interface ClockProps {
  className?: string;
}

/** Live wall clock in `shell.json → ui.clockFormat`. */
export function Clock({ className }: ClockProps): JSX.Element {
  const { t } = useTranslation();
  const fmt = useSettingsStore((s) => s.shellConfig?.ui.clockFormat ?? 'HH:mm');
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <time
      dateTime={now.toISOString()}
      aria-label={t('lock.clock')}
      className={clsx('tnum num-dot leading-none text-text', className)}
    >
      {formatClock(now, fmt)}
    </time>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Locked session → unlock with PIN / password
// ---------------------------------------------------------------------------------------------------------------------

export interface UnlockFormProps {
  onSuccess?: (session: Session) => void;
  className?: string;
}

type UnlockMethod = 'pin' | 'password';

/** PIN first only for a player who has one (`auth.status.pinSet`); otherwise the password. */
const unlockMethodFor = (pinSet: boolean | null): UnlockMethod => (pinSet === true ? 'pin' : 'password');

export function UnlockForm({ onSuccess, className }: UnlockFormProps): JSX.Element {
  const { t } = useTranslation();
  const { user, unlock, busy } = useSession();
  const reload = useSessionStore((s) => s.load);
  const pinSet = useAuthStore((s) => s.pinSet);
  const setLockedByStaff = useAuthStore((s) => s.setLockedByStaff);
  const [method, setMethod] = useState<UnlockMethod>(() => unlockMethodFor(pinSet));
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  // `pinSet` arrives with `auth.status` after the lock: follow it until the player picks a tab.
  const picked = useRef(false);
  useEffect(() => {
    if (!picked.current) {
      setMethod(unlockMethodFor(pinSet));
    }
  }, [pinSet]);
  const tabs = useMemo<TabItem<UnlockMethod>[]>(
    () => [
      { key: 'pin', label: t('lock.pin') },
      { key: 'password', label: t('lock.methodPassword') },
    ],
    [t],
  );

  const switchMethod = (m: UnlockMethod): void => {
    picked.current = true;
    setMethod(m);
    setSecret('');
    setError(null);
  };

  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    const v = secret.trim();
    if (method === 'pin') {
      if (v.length === 0) {
        setError(t('lock.pinRequired'));
        return;
      }
      if (!/^\d{4,6}$/.test(v)) {
        setError(t('lock.pinInvalid'));
        return;
      }
    } else if (v.length === 0) {
      setError(t('lock.passwordRequired'));
      return;
    }
    setError(null);
    try {
      const session = await unlock(method === 'pin' ? { pin: v } : { password: v });
      setSecret('');
      onSuccess?.(session);
    } catch (err) {
      const shellErr = toShellApiError(err);
      const reason = errorReason(shellErr.details);
      setSecret('');
      if (shellErr.code === 'forbidden' && reason === 'staffLock') {
        // Locked from the desk: no secret of the player's opens it; the screen says so instead of the form.
        setLockedByStaff(true);
        return;
      }
      if (shellErr.code === 'conflict') {
        // Not locked any more (admin unlocked / session ended): resync and let the screen re-route.
        void reload();
      }
      const message = loginErrorMessage(shellErr, method === 'pin' ? 'unlockPin' : 'unlockPassword');
      const lockedOut = method === 'pin' && errorDetails(shellErr.details)['attemptsLeft'] === 0;
      if (reason === 'noPin' || lockedOut) {
        // No PIN on the account (any more), or PIN unlocks locked out (even the right one is refused): the password.
        picked.current = true;
        setMethod('password');
      }
      setError(message);
    }
  };

  const name = user?.displayName ?? t('common.unknown');

  return (
    <form
      onSubmit={(e) => void submit(e)}
      noValidate
      className={clsx('flex flex-col items-center gap-5 text-center', className)}
    >
      <Avatar name={name} src={user?.avatarUrl} size="xl" ring />
      <div>
        <h1 className="font-display text-3xl font-light leading-tight tracking-tight text-text">{name}</h1>
        <p className="mt-1 text-balance text-base text-muted">{t('lock.lockedHint')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Badge tone="accent" size="lg" dot>
          {t('lock.locked')}
        </Badge>
      </div>
      <Tabs items={tabs} value={method} onChange={switchMethod} label={t('lock.chooseMethod')} idPrefix="unlock" />
      <Input
        key={method}
        name={method}
        size="lg"
        type="password"
        inputMode={method === 'pin' ? 'numeric' : undefined}
        autoComplete={method === 'pin' ? 'one-time-code' : 'new-password'}
        maxLength={method === 'pin' ? 6 : undefined}
        autoFocus
        label={method === 'pin' ? t('lock.pin') : t('lock.password')}
        placeholder={method === 'pin' ? t('lock.pinPlaceholder') : t('lock.passwordPlaceholder')}
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
        error={error}
        disabled={busy}
        wrapperClassName="text-left"
      />
      <Button type="submit" size="xl" block loading={busy}>
        {busy ? t('lock.unlocking') : method === 'pin' ? t('lock.unlockWithPin') : t('lock.unlockWithPassword')}
      </Button>
    </form>
  );
}

/**
 * Locked from the cash desk (`auth.status.lockedByStaff`): only the desk unlocks it (`session.unlock` answers `403
 * staffLock`), so there is no PIN or password form to try — the screen says who locked it and where to go.
 */
export function StaffLockCard({ className }: { className?: string }): JSX.Element {
  const { t } = useTranslation();
  const { user } = useSession();
  const name = user?.displayName ?? t('common.unknown');
  return (
    <div role="status" className={clsx('flex flex-col items-center gap-5 py-4 text-center', className)}>
      <Avatar name={name} src={user?.avatarUrl} size="xl" ring />
      <div>
        <h1 className="font-display text-3xl font-light leading-tight tracking-tight text-text">
          {t('lock.staffLockedTitle')}
        </h1>
        <p className="mt-2 text-balance text-base text-muted">{t('lock.staffLockedHint')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Badge tone="danger" size="lg" dot>
          {t('lock.locked')}
        </Badge>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------------------------------------------------

const BellIcon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 21h4" />
  </svg>
);

/**
 * Sign-in / unlock screen (route `/lock`, outside the AppShell). Re-routes to the default screen as soon as an open,
 * unlocked session exists; starts pay as you go when the user is logged in without a session (D-115); drops to `/idle`
 * after the idle timeout while nobody is signed in.
 */
/**
 * The only line about this PC's connection on the sign-in screen, and only while it is down — a player about to sign
 * in needs to know why it might not work; when all is well there is nothing to say.
 */
/** The lock screen's own veil over the club art, as before the designer (D-105 dims it the owner's way). */
const ART_VEIL =
  'linear-gradient(180deg, rgb(var(--c-bg) / 0.8) 0%, rgb(var(--c-bg) / 0.35) 28%, rgb(var(--c-bg) / 0.4) 62%, rgb(var(--c-bg) / 0.92) 100%)';

/** Name of a games disk on the preparing screen: the helper's libraries by name, a library root as it is. */
function diskLabel(library: string, t: (key: string) => string): string {
  return library === 'games' ? t('lock.preparing.games') : library === 'solo' ? t('lock.preparing.solo') : library;
}

/**
 * SHELL_CHANGES 86: while the diskless helper is still attaching the games disks no one signs in — a player would land
 * in an empty library. The card shows how far each disk is; with no disk at all after the wait, the PC is "not ready"
 * and the player is sent to the administrator.
 */
function PreparingCard({ readiness }: { readiness: PcReadiness }): JSX.Element {
  const { t } = useTranslation();
  const notReady = readiness.state === 'notReady';
  return (
    <div role="status" aria-live="polite" className="flex flex-col items-center gap-5 py-6 text-center">
      {!notReady && <Spinner size="xl" />}
      <div>
        <h1 className="font-display text-3xl font-light leading-tight tracking-tight text-text">
          {notReady ? t('lock.preparing.notReadyTitle') : t('lock.preparing.title')}
        </h1>
        <p className="mt-1 text-balance text-base text-muted">
          {notReady ? t('lock.preparing.notReadyHint') : t('lock.preparing.hint')}
        </p>
      </div>
      {readiness.disks.length > 0 && (
        <ul className="flex w-full flex-col gap-2" aria-label={t('lock.preparing.disks')}>
          {readiness.disks.map((d) => {
            const state =
              d.state === 'mounted'
                ? 'ready'
                : d.state === 'attaching' || d.state === 'preparing'
                  ? 'attaching'
                  : 'unavailable';
            return (
              <li
                key={`${d.library}-${d.letter ?? ''}`}
                className="flex items-center justify-between gap-3 rounded-md bg-text/[0.04] px-4 py-2.5 text-base"
              >
                <span className="truncate text-text">
                  {diskLabel(d.library, t)}
                  {d.letter && <span className="ml-2 font-mono text-sm text-muted">{d.letter}:</span>}
                </span>
                <Badge tone={state === 'ready' ? 'success' : state === 'attaching' ? 'accent' : 'neutral'} size="sm">
                  {t(`lock.preparing.state.${state}`)}
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Why the player was signed out (`auth.expired`): the desk ended the session, seated someone else, moved it, … */
function ExpiredNote(): JSX.Element | null {
  const { t, i18n } = useTranslation();
  const reason = useAuthStore((s) => s.expiredReason);
  const relogin = useAuthStore((s) => s.relogin);
  if (!reason || relogin) {
    return null;
  }
  const key = `lock.expired.${reason}`;
  return (
    <p role="status" className="mb-4 rounded-md bg-accent/15 px-4 py-3 text-base text-accent">
      {i18n.exists(key) ? t(key) : t('lock.expired.unknown')}
    </p>
  );
}

/**
 * The player whose sign-in ran out mid-session (`auth.expired {tokenExpired}`; the Agent keeps the session locked). A
 * member: their name, why, and the password tab with their username filled in — signing in again (any method) picks
 * the session back up. A guest cannot sign in to it again: the desk unlocks it.
 */
function ReloginNote(): JSX.Element | null {
  const { t } = useTranslation();
  const relogin = useAuthStore((s) => s.relogin);
  const clear = useAuthStore((s) => s.clearRelogin);
  if (!relogin) {
    return null;
  }
  return (
    <div role="status" className="mb-4 flex items-center gap-4 rounded-md bg-accent/15 px-4 py-3 text-left">
      <Avatar name={relogin.displayName} src={relogin.avatarUrl} size="md" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-text">
          {relogin.guest ? t('lock.relogin.guestTitle') : t('lock.relogin.title', { name: relogin.displayName })}
        </p>
        <p className="text-sm text-muted">{relogin.guest ? t('lock.relogin.guestHint') : t('lock.relogin.hint')}</p>
        {!relogin.guest && (
          <button
            type="button"
            data-nav="true"
            onClick={clear}
            className="focus-ring mt-1 rounded-sm text-sm font-medium text-accent underline-offset-2 hover:underline"
          >
            {t('lock.relogin.other')}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * `409 activeSessionElsewhere`: the player's session is open on another PC. «End the session on PC N and sign in
 * here» repeats the same sign-in with `endElsewhere: true` (its secrets were kept in memory for this one retry only);
 * cancel forgets them.
 */
function ElsewhereDialog(): JSX.Element {
  const { t } = useTranslation();
  const elsewhere = useAuthStore((s) => s.elsewhere);
  const confirm = useAuthStore((s) => s.endElsewhereAndLogin);
  const cancel = useAuthStore((s) => s.cancelElsewhere);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept while the retry runs: the store clears `elsewhere` as it sends it.
  const [shown, setShown] = useState(elsewhere);
  useEffect(() => {
    if (elsewhere) {
      setShown(elsewhere);
      setError(null);
    }
  }, [elsewhere]);
  const pc = shown?.pcName ?? null;

  const close = (): void => {
    cancel();
    setShown(null);
    setError(null);
  };

  const endThere = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await confirm();
      setShown(null);
    } catch (e) {
      setError(describeError(e, 'login'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={shown !== null}
      onClose={() => !busy && close()}
      title={pc ? t('lock.elsewhere.title', { pc }) : t('lock.elsewhere.titleUnknown')}
      description={t('lock.elsewhere.body')}
      size="md"
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={close} disabled={busy}>
            {t('common.cancel')}
          </Button>
          {error === null && (
            <Button variant="cta" size="lg" loading={busy} onClick={() => void endThere()}>
              {pc ? t('lock.elsewhere.confirm', { pc }) : t('lock.elsewhere.confirmUnknown')}
            </Button>
          )}
        </>
      }
    >
      {error && (
        <p role="alert" className="rounded-md bg-danger/15 px-4 py-3 text-base font-medium text-danger">
          {error}
        </p>
      )}
    </Modal>
  );
}

export default function LockScreen(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, isOpen, isLocked } = useSession();
  const ready = useAuthStore((s) => s.ready);
  const readiness = useAuthStore((s) => s.readiness);
  const pcReady = useAuthStore(selectPcReady);
  const lockedByStaff = useAuthStore((s) => s.lockedByStaff);
  const relogin = useAuthStore((s) => s.relogin);
  const defaultRoute = '/home';
  const look = useScreenLook('lock');
  const tint = useTintStyle();
  const brandAt = look.logo.position;
  const lockScreenPower = useSettingsStore(selectFeature('lockScreenPower'));
  const animations = useMotion();
  const playlist = useSettingsStore((s) => s.shellConfig?.ads.playlist);
  // The club's own art, the same the attract screen plays — stills only: a moving picture behind a code the player is
  // trying to scan is a distraction, not a showcase.
  const art = useMemo(() => (playlist ?? []).filter((i) => i.type === 'image'), [playlist]);
  const push = useNotificationsStore((s) => s.push);
  const pushError = useNotificationsStore((s) => s.pushError);
  const [calling, setCalling] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const { idle } = useIdle();
  useGamepad();

  const hasUser = user !== null;

  useEffect(() => {
    trackScreen(pathname);
  }, [pathname]);

  // Between players, pick up what the owner changed in the admin console (name, wallpaper, banners, rules): the Agent
  // writes the server's club block into shell.json whenever the config version moves.
  useEffect(() => {
    void useSettingsStore.getState().load();
    void useGamesStore.getState().load(true);
  }, []);

  // A session open before the PC is ready (restored after an Agent restart, opened at the desk) waits here too.
  useEffect(() => {
    if (isPrivateSessionReady(hasUser, isOpen, isLocked, pcReady)) {
      navigate(defaultRoute, { replace: true });
    }
  }, [hasUser, isOpen, isLocked, pcReady, defaultRoute, navigate]);

  useEffect(() => {
    if (idle && !hasUser && !isLocked) {
      navigate('/idle', { replace: true });
    }
  }, [idle, hasUser, isLocked, navigate]);

  const reloginMember = relogin && !relogin.guest ? relogin : null;

  const callAdmin = async (): Promise<void> => {
    setCalling(true);
    try {
      await api.system.callAdmin('help');
      push({
        id: 'call-admin',
        title: t('notifications.callAdminSent'),
        body: t('admin.adminOnWay'),
        level: 'success',
        source: 'system',
      });
    } catch (e) {
      pushError(e, t('admin.callAdminTitle'));
    } finally {
      setCalling(false);
    }
  };

  const duration = animations ? 0.3 : 0;

  return (
    <div className="relative h-full w-full overflow-hidden" style={tint} data-testid="lock-screen">
      {/* The owner's wallpaper from the admin console, when set, wins over the rotating art. */}
      {!look.wallpaperUrl && art.length > 0 ? (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
          <AdsCarousel items={art} showCounter={false} />
          <div
            className="absolute inset-0"
            style={{
              background: veil(look.dim, ART_VEIL),
              ...(look.blur ? { backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)' } : {}),
            }}
          />
        </div>
      ) : (
        <Background dim={0.6} screen="lock" />
      )}
      <div className="relative z-10 flex h-full w-full flex-col gap-[var(--gap)] px-[var(--gutter)] py-[var(--gap)]">
        {/* The club's mark where the owner put it (D-105); the language and the clock take the other side. */}
        <header
          className={clsx(
            'items-start gap-[var(--gap)]',
            brandAt === 'topCenter' ? 'grid grid-cols-[1fr_auto_1fr]' : 'flex justify-between',
            brandAt === 'topRight' && 'flex-row-reverse',
            // With the mark above the card, the language and clock float in the corner: the card keeps the height.
            brandAt === 'center' && 'absolute inset-x-[var(--gutter)] top-[var(--gap)] z-10',
          )}
        >
          {brandAt === 'topCenter' && <span aria-hidden="true" />}
          {brandAt !== 'center' ? <ClubBrand screen="lock" logo={look.logo} /> : <span aria-hidden="true" />}
          {(
            <div
              className={clsx(
                'flex items-center gap-[var(--gap)]',
                brandAt === 'topCenter' ? 'justify-self-end' : brandAt !== 'topRight' && 'ml-auto',
              )}
            >
              {look.clock && <Clock className="text-3xl" />}<AppearanceSwitch />
            </div>
          )}
        </header>

        <main
          className={clsx(
            'flex min-h-0 flex-1 items-center justify-center pb-[var(--vk-h,0px)]',
            brandAt === 'center' && 'flex-col gap-[clamp(0.75rem,2.5vh,2rem)]',
          )}
        >
          {/* Above the card, never over it: the card shrinks (and scrolls) before the two overlap. */}
          {brandAt === 'center' && <ClubBrand screen="lock" logo={look.logo} className="max-w-full shrink-0" />}
          <motion.div
            ref={card}
            initial={animations ? { opacity: 0, y: 16, scale: 0.985 } : false}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration, ease: 'easeOut' }}
            // Frosted over the club's art rather than a solid slab cut out of it; the accent line on top marks the
            // one panel to look at.
            className="ez-auth-card glass-strong themed-scrollbar relative max-h-full min-h-0 w-[min(92vw,32rem)] overflow-y-auto overflow-x-hidden rounded-xl p-[clamp(1.25rem,3vh,2rem)]"
          >
            {!ready ? (
              <div className="flex justify-center py-16">
                <Spinner size="xl" />
              </div>
            ) : !pcReady && readiness ? (
              <PreparingCard readiness={readiness} />
            ) : isLocked ? (
              lockedByStaff ? (
                <StaffLockCard />
              ) : (
                <UnlockForm />
              )
            ) : hasUser && isOpen ? (
              <div className="flex justify-center py-16"><Spinner size="xl" /></div>
            ) : (
              <>
                {/* Spacing follows the screen height: at 1366×768 the QR card has to fit without a scrollbar. */}
                <div className="mb-[clamp(0.875rem,2.2vh,1.5rem)] text-center">
                  <h1 className="font-display text-3xl font-light leading-tight tracking-tight text-text">
                    {look.text(look.title, t('lock.title'))}
                  </h1>
                  <p className="mt-1 text-balance text-base text-muted">
                    {look.text(look.subtitle, t('lock.subtitle'))}
                  </p>
                </div>
                <ExpiredNote />
                <ReloginNote />
                {hasUser && <p role="status" className="mb-4 rounded-md bg-accent/15 px-4 py-3 text-sm text-accent">{t('privateClub.sessionUnavailable')}</p>}
                <LoginForm key={reloginMember?.userId ?? user?.id ?? ''} initialUsername={reloginMember?.username ?? user?.username} />
              </>
            )}
          </motion.div>
        </main>

        <footer className="flex items-end justify-between gap-[var(--gap)]">
          <span aria-hidden="true" />
          <div className="flex items-center gap-[var(--gap)]">
            {/* Power without the PIN, also on «Подготовка ПК…» (SHELL_CHANGES 93); never during a session or the desk's lock. */}
            {ready && lockScreenPower && !hasUser && !isOpen && !lockedByStaff && <PowerButtons />}
            <Button variant="ghost" size="lg" icon={BellIcon} loading={calling} onClick={() => void callAdmin()}>
              {t('lock.callAdmin')}
            </Button>
          </div>
        </footer>
      </div>

      <ElsewhereDialog />
      <NotificationCenter />
    </div>
  );
}
