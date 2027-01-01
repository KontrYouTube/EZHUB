import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { api } from '@/lib/tauri';
import { describeError } from '@/store/notifications';

type Policy = Awaited<ReturnType<typeof api.system.downloadPolicy>>;

const DownloadIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v13m-5-5 5 5 5-5M4 17v4h16v-4" />
  </svg>
);

/** The guest can ask an administrator to authorize this PC, without switching the signed-in player. */
export function GuestDownloadPolicyButton(): JSX.Element {
  const { t } = useTranslation();
  const id = useId();
  const passwordRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setPolicy(null);
    setError(null);
    api.system.downloadPolicy()
      .then((next) => { if (alive) setPolicy(next); })
      .catch(() => { if (alive) setError(t('privateClub.downloadPolicyError')); });
    return () => { alive = false; };
  }, [open, t]);

  const close = (): void => {
    if (submitting.current) return;
    setOpen(false);
    setUsername('admin');
    setPassword('');
    setPolicy(null);
    setError(null);
  };

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (submitting.current || !policy || !username.trim() || !password) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    const secret = password;
    setPassword('');
    try {
      setPolicy(await api.system.setDownloadPolicy(!policy.allowGuestDownloads, { username: username.trim(), password: secret }));
    } catch (err) {
      setError(describeError(err, 'login'));
      passwordRef.current?.focus();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Button variant="ghost" iconOnly icon={DownloadIcon} className="h-10 w-10 text-muted hover:text-text"
        aria-label={t('privateClub.guestDownloadButton')} title={t('privateClub.guestDownloadButton')}
        onClick={() => setOpen(true)} />
      <Modal open={open} onClose={close} closeOnEscape={!busy} closeOnBackdrop={!busy} showClose={!busy}
        title={t('privateClub.guestDownloadButton')} description={t('privateClub.guestDownloadDescription')}
        size="md" initialFocusRef={passwordRef} footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={close}>{t('common.close')}</Button>
            <Button type="submit" form={id} disabled={!policy || !username.trim() || !password} loading={busy}>
              {t(policy?.allowGuestDownloads ? 'privateClub.guestDownloadDisable' : 'privateClub.guestDownloadEnable')}
            </Button>
          </>
        }>
        <form id={id} onSubmit={(event) => void submit(event)} autoComplete="off" className="flex flex-col gap-4">
          <p aria-live="polite" className="rounded-md bg-text/[0.04] p-3">
            <span className="text-muted">{t('privateClub.downloadGuestThisPc')}: </span>
            <strong>{policy ? t(policy.allowGuestDownloads ? 'privateClub.downloadAllowed' : 'privateClub.downloadBlocked') : t('common.loading')}</strong>
          </p>
          <Input label={t('lock.username')} name="username" value={username} onChange={(event) => setUsername(event.target.value)}
            disabled={busy} autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={32} />
          <Input ref={passwordRef} label={t('privateClub.download.password')} name="downloadPolicyPassword" value={password}
            onChange={(event) => setPassword(event.target.value)} type="password" disabled={busy} autoComplete="off" maxLength={128} />
          {error && <p role="alert" className="rounded-md bg-danger/15 px-4 py-3 text-sm font-medium text-danger">{error}</p>}
        </form>
      </Modal>
    </>
  );
}
