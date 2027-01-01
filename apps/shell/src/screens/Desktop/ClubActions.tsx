import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { adminDesktopLabelKey } from '@/lib/privateClub';
import { api } from '@/lib/tauri';
import { useAuthStore } from '@/store/auth';
import { describeError, useNotificationsStore } from '@/store/notifications';

const BellIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2zM10 21h4" />
  </svg>
);

const DesktopIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" />
  </svg>
);

/** Administrator credentials are passed only to the authenticated native operation;
 * a player session and its role remain untouched until the Agent has verified the password.
 */
function AdminDesktopDialog({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [username, setUsername] = useState('admin');
  const [pinMode, setPinMode] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      setPassword('');
      setUsername('admin');
      setPinMode(false);
      setError(null);
    }
  }, [open]);

  const close = (): void => {
    if (!submitting.current) {
      setPassword('');
      onClose();
    }
  };

  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (submitting.current || (pinMode ? !/^[0-9]{5}$/.test(password) : !username.trim() || !password)) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const secret = password;
    setPassword('');
    try {
      // No mock success, cached PIN or client-role assertion: this invokes the native
      // server-verified administrator path. The successful operation closes the shell.
      if (pinMode) await api.system.desktopExitPin(secret);
      else await api.system.adminDesktop(username.trim(), secret);
      onClose();
    } catch (err) {
      setError(describeError(err, 'login'));
      passwordRef.current?.focus();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={close}
      closeOnEscape={!busy}
      closeOnBackdrop={!busy}
      showClose={!busy}
      title={t('privateClub.adminTitle')}
      description={t('privateClub.adminDescription')}
      size="md"
      initialFocusRef={passwordRef}
      footer={
        <>
          <Button variant="ghost" size="lg" onClick={close} disabled={busy}>{t('common.cancel')}</Button>
          <Button form={id} type="submit" variant="primary" size="lg" disabled={pinMode ? !/^[0-9]{5}$/.test(password) : !username.trim() || !password} loading={busy}>
            {t(pinMode ? 'privateClub.confirmDesktopPin' : 'privateClub.confirmAdminExit')}
          </Button>
        </>
      }
    >
      <form id={id} className="flex flex-col gap-4" autoComplete="off" onSubmit={(e) => void submit(e)}>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { setPinMode(!pinMode); setPassword(''); setError(null); }}>{t(pinMode ? 'privateClub.useAdminLogin' : 'privateClub.useDesktopPin')}</Button>
        {!pinMode && <Input label={t('lock.username')} name="adminUsername" value={username} onChange={(e) => setUsername(e.target.value)} size="lg" spellCheck={false} autoComplete="off" autoCapitalize="none" disabled={busy} maxLength={32} />}
        <Input ref={passwordRef} label={t(pinMode ? 'privateClub.desktopPin' : 'lock.password')} name="adminPassword" value={password} onChange={(e) => setPassword(pinMode ? e.target.value.replace(/[^0-9]/g, '') : e.target.value)} size="lg" type="password" inputMode={pinMode ? 'numeric' : undefined} autoComplete="off" disabled={busy} maxLength={pinMode ? 5 : 128} />
        {error && <p role="alert" className="rounded-md bg-danger/15 px-4 py-3 text-base font-medium text-danger">{error}</p>}
      </form>
    </Modal>
  );
}

/** Home actions replace the old paid-time strip without changing the game hero or navigation style. */
export function ClubActions(): JSX.Element {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const push = useNotificationsStore((s) => s.push);
  const pushError = useNotificationsStore((s) => s.pushError);
  const [calling, setCalling] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);

  const openDesktop = async (): Promise<void> => {
    if (user?.role !== 'admin') { setAdminOpen(true); return; }
    try { await api.system.adminDesktopCurrent(); } catch (err) { pushError(err, t('privateClub.exitDesktop')); setAdminOpen(true); }
  };

  const callAdmin = async (): Promise<void> => {
    setCalling(true);
    try {
      await api.system.callAdmin('help');
      push({ id: 'call-admin', title: t('notifications.callAdminSent'), level: 'success', source: 'system' });
    } catch (err) {
      pushError(err, t('admin.callAdminTitle'));
    } finally {
      setCalling(false);
    }
  };

  return (
    <section aria-label={t('privateClub.account')} className="glass flex flex-wrap items-center justify-between gap-4 rounded-xl p-4 sm:px-5">
      {user && (
        <div className="flex min-w-0 items-center gap-3">
          <Avatar name={user.displayName} src={user.avatarUrl ?? null} size="md" />
          <div className="min-w-0">
            <p className="hud-label">{t(user.role === 'admin' ? 'privateClub.roleAdmin' : 'privateClub.rolePlayer')}</p>
            <p className="truncate font-semibold text-text">{user.username}</p>
          </div>
        </div>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-3">
        <Button variant="primary" size="lg" icon={BellIcon} loading={calling} onClick={() => void callAdmin()}>
          {t('desktop.callAdmin')}
        </Button>
        <Button variant="secondary" size="lg" icon={DesktopIcon} onClick={() => void openDesktop()}>
          {t(adminDesktopLabelKey(user?.role))}
        </Button>
      </div>
      <AdminDesktopDialog open={adminOpen} onClose={() => setAdminOpen(false)} />
    </section>
  );
}
