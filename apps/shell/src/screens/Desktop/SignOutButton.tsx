import { useRef, useState } from 'react';
import { Input } from '@/components/ui/Input';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useAuthStore } from '@/store/auth';
import { describeError } from '@/store/notifications';

const Icon = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M10 17l5-5-5-5m5 5H3m11-9h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5" />
  </svg>
);

/** Ends only the authenticated club session. This never invokes a desktop or power command. */
export function SignOutButton(): JSX.Element {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const logout = useAuthStore((s) => s.logout);
  const failure = useAuthStore((s) => s.logoutFailure);
  const dismissFailure = useAuthStore((s) => s.dismissLogoutFailure);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pin, setPin] = useState('');
  const submitting = useRef(false);
  const pinRef = useRef<HTMLInputElement>(null);
  const close = (): void => {
    if (!busy) {
      dismissFailure();
      setPin('');
      setOpen(false);
    }
  };
  const signOut = async (): Promise<void> => {
    if (submitting.current || !/^[0-9]{5}$/.test(pin)) return;
    submitting.current = true;
    const proof = pin;
    setPin('');
    setBusy(true);
    try {
      if (await logout('user', proof)) {
        setOpen(false);
        navigate('/lock', { replace: true });
      }
    } finally {
      submitting.current = false;
      setBusy(false);
      pinRef.current?.focus();
    }
  };
  return (
    <>
      <Button
        variant="ghost"
        size="md"
        icon={Icon}
        className="whitespace-nowrap"
        onClick={() => {
          dismissFailure();
          setPin('');
          setOpen(true);
        }}
      >
        {t('privateClub.signOut')}
      </Button>
      <Modal
        open={open}
        onClose={close}
        closeOnBackdrop={!busy}
        closeOnEscape={!busy}
        showClose={!busy}
        title={t('privateClub.signOutTitle')}
        description={t('privateClub.signOutDescription')}
        size="sm"
        initialFocusRef={pinRef}
        footer={
          <>
            <Button variant="ghost" size="lg" onClick={close} disabled={busy}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="lg" loading={busy} disabled={!/^[0-9]{5}$/.test(pin)} onClick={() => void signOut()}>
              {t('privateClub.signOut')}
            </Button>
          </>
        }
      >
        <Input ref={pinRef} label={t('privateClub.desktopPin')} type="password" inputMode="numeric" autoComplete="off" maxLength={5} disabled={busy} value={pin} onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, ''))} onKeyDown={(e) => { if (e.key === 'Enter') void signOut(); }} />
        {failure && (
          <p role="alert" className="rounded-md bg-danger/15 px-4 py-3 text-base text-danger">
            {t('privateClub.signOutFailed', { error: describeError(failure.error) })}
          </p>
        )}
      </Modal>
    </>
  );
}
