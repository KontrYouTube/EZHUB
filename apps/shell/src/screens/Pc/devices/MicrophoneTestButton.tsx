import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useAuthStore } from '@/store/auth';
import { useSessionStore } from '@/store/session';
import { useNotificationsStore } from '@/store/notifications';
import { browserMicrophoneTestDependencies, LocalMicrophoneTest, type MicTestState } from './localMicrophoneTest';

function currentScope(): string | null {
  const { user, status } = useAuthStore.getState();
  const { session, state } = useSessionStore.getState();
  return user && status !== 'loading' && session && state === 'active' && session.userId === user.id &&
    useNotificationsStore.getState().agentConnected
    ? JSON.stringify([user.id, session.id]) : null;
}

export function MicrophoneTestButton(): JSX.Element {
  const { t } = useTranslation();
  const [scope, setScope] = useState<string | null>(null);
  const [state, setState] = useState<MicTestState>('idle');
  const [level, setLevel] = useState(0);
  const controller = useRef<LocalMicrophoneTest | null>(null);
  const user = useAuthStore(s => s.user);
  const sessionId = useSessionStore(s => s.session?.id);
  const sessionState = useSessionStore(s => s.state);
  const connected = useNotificationsStore(s => s.agentConnected);
  const close = useCallback(() => {
    controller.current?.stop();
    setScope(null);
  }, []);

  useLayoutEffect(() => {
    if (!scope) return undefined;
    let mounted = true;
    const eligible = (): boolean => mounted && currentScope() === scope && !document.hidden;
    const test = new LocalMicrophoneTest(browserMicrophoneTestDependencies, (next, meter) => {
      if (mounted) { setState(next); setLevel(meter); }
    }, eligible);
    controller.current = test;
    setState('idle');
    setLevel(0);
    function revoke(): void {
      test.stop();
      setScope(null);
    }
    function check(): void { if (!eligible()) revoke(); }
    function blur(): void {
      // The WebView permission prompt can briefly take focus while starting.
      // A running monitor must stop if the player changes windows.
      if (test.running && document.visibilityState !== 'visible') revoke();
      else if (test.active) revoke();
    }
    const unsubscribers = [useAuthStore.subscribe(check), useSessionStore.subscribe(check),
      useNotificationsStore.subscribe(check)];
    document.addEventListener('visibilitychange', check);
    window.addEventListener('pagehide', revoke);
    window.addEventListener('blur', blur);
    navigator.mediaDevices?.addEventListener('devicechange', revoke);
    check();
    return () => {
      mounted = false;
      test.stop();
      if (controller.current === test) controller.current = null;
      unsubscribers.forEach(unsubscribe => unsubscribe());
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('pagehide', revoke);
      window.removeEventListener('blur', blur);
      navigator.mediaDevices?.removeEventListener('devicechange', revoke);
    };
  }, [scope]);

  const running = state === 'starting' || state === 'active';
  return (
    <>
      <Button variant="secondary" disabled={!user || !sessionId || sessionState !== 'active' || !connected}
        onClick={() => { const key = currentScope(); if (key && !document.hidden) setScope(key); }}>
        {t('microphone.test.open')}
      </Button>
      <Modal open={scope !== null} onClose={close} size="sm" title={t('microphone.test.open')}
        description={t('microphone.test.notice')}
        footer={<Button variant={running ? 'secondary' : 'primary'} onClick={() => {
          if (controller.current?.running) controller.current.stop();
          else void controller.current?.start();
        }}>{t(running ? 'microphone.test.stop' : 'microphone.test.start')}</Button>}>
        <div className="grid gap-3">
          <p role="status" aria-live="polite" className="text-sm text-muted">{t('microphone.test.' + state)}</p>
          <label className="grid gap-2 text-sm text-muted">
            {t('microphone.test.level')}
            <meter min={0} max={100} value={level} className="h-3 w-full" />
          </label>
        </div>
      </Modal>
    </>
  );
}
