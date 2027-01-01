import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { api } from '@/lib/tauri';
import { useGamesStore } from '@/store/games';

type Offer = NonNullable<Awaited<ReturnType<typeof api.system.privateUpdatePrompt>>['offer']>;
type Decision = 'download' | 'defer' | 'install';

/** Non-forcing update prompt. The Agent, not the webview, owns consent and all signature checks. */
export function PrivateUpdateDialog({ suppressed = false }: { suppressed?: boolean }): JSX.Element {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [busy, setBusy] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState(false);
  const inFlight = useRef(false);
  const decisionEpoch = useRef(0);
  const running = useGamesStore((s) => s.running.length);

  useEffect(() => {
    let canceled = false;
    let pending = false;
    const poll = async () => {
      if (pending || inFlight.current) return;
      pending = true;
      const epoch = decisionEpoch.current;
      try {
        const result = await api.system.privateUpdatePrompt();
        if (!canceled && epoch === decisionEpoch.current) {
          const p = result.offer;
          setOffer(p && (p.phase === 'download' || p.phase === 'downloading' || p.phase === 'verifying' || p.phase === 'install' || p.phase === 'waiting') ? p : null);
        }
      } catch {
        if (!canceled && epoch === decisionEpoch.current) setOffer(null);
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { canceled = true; window.clearInterval(timer); };
  }, []);

  const decide = async (action: Decision) => {
    if (!offer || inFlight.current || (offer.phase !== 'download' && offer.phase !== 'install' && offer.phase !== 'waiting')) return;
    inFlight.current = true;
    decisionEpoch.current++;
    setBusy(true);
    if (action === 'install') setInstalling(true);
    setError(false);
    try {
      await api.system.privateUpdateDecide(offer.releaseId, action);
      setOffer(null);
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
      setInstalling(false);
    }
  };

  const install = offer?.phase === 'install';
  const downloading = offer?.phase === 'downloading';
  const verifying = offer?.phase === 'verifying';
  if (offer && installing) {
    return (
      <aside data-testid="private-update-installing" className="ez-update-banner glass-strong fixed bottom-6 right-6 z-50 w-[min(24rem,calc(100vw-3rem))] rounded-xl p-4" aria-live="polite" role="status">
        <div className="text-sm font-medium">Установка EZHUB v{offer.version}</div>
        <progress className="mt-3 h-2 w-full accent-accent" aria-label="Подготовка установки" max={100} />
        <p className="mt-2 text-xs text-muted">После подтверждения Windows установка начнётся автоматически. Не запускайте её повторно; приложение перезапустится.</p>
      </aside>
    );
  }
  if (offer?.phase === 'waiting' && !suppressed) {
    return (
      <aside className="ez-update-banner glass-strong fixed bottom-6 right-6 z-50 w-[min(24rem,calc(100vw-3rem))] rounded-xl p-4" aria-live="polite">
        <div className="text-sm font-medium">Обновление v{offer.version} готово</div>
        <p className="my-2 text-xs text-muted">Игры должны быть закрыты. После подтверждения Windows установка начнётся автоматически.</p>
        <Button variant="secondary" loading={busy} onClick={() => void decide('install')}>Установить сейчас</Button>
        {error && <p role="alert" className="mt-2 text-xs text-danger">Установка не началась или была отменена. Проверь подтверждение Windows и попробуй снова.</p>}
      </aside>
    );
  }  if (offer && (downloading || verifying) && !suppressed) {
    const total = offer.size > 0 ? offer.size : 1;
    const bytes = Math.max(0, Math.min(total, offer.downloadedBytes ?? 0));
    const percent = Math.floor(bytes * 100 / total);
    return (
      <aside data-testid="private-update-progress" className="ez-update-banner glass-strong fixed bottom-6 right-6 z-50 w-[min(24rem,calc(100vw-3rem))] rounded-xl p-4" aria-live="polite">
        <div className="flex justify-between gap-2 text-sm font-medium"><span>{verifying ? 'Проверка подписи' : 'Загрузка обновления'}</span><span>v{offer.version}</span></div>
        <progress className="mt-3 h-2 w-full accent-accent" aria-label={verifying ? 'Проверка подписи обновления' : 'Ход загрузки обновления'} max={total} {...(verifying ? {} : { value: bytes })} />
        <div className="mt-2 flex justify-between gap-2 text-xs text-muted"><span>{(bytes / 1048576).toFixed(1)} / {(offer.size / 1048576).toFixed(1)} МБ</span><span>{verifying ? 'Проверяем' : `${percent}%`}</span></div>
      </aside>
    );
  }
  return (
    <Modal
      open={!!offer && (offer.phase === 'download' || offer.phase === 'install') && !suppressed && running === 0}
      onClose={() => void decide('defer')}
      title={install ? 'Обновление готово' : 'Доступно обновление'}
      description={install
        ? 'Архив проверен. Игры должны быть закрыты. Нажмите «Установить сейчас», подтвердите Windows; EZHUB перезапустится без перезагрузки ПК.'
        : 'Новая версия EZHUB. Загрузите её сейчас или отложите на 30 минут.'}
      closeOnBackdrop={false}
      closeOnEscape={false}
      showClose={false}
      size="sm"
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={() => void decide('defer')}>Отложить на 30 мин</Button>
          <Button loading={busy} onClick={() => void decide(install ? 'install' : 'download')}>
            {install ? 'Установить сейчас' : 'Загрузить'}
          </Button>
        </>
      }
    >
      {offer && <div className="space-y-2 text-sm">
        <div>Версия: {offer.version}</div>
        <div>Размер: {(offer.size / 1048576).toFixed(1)} МБ</div>
        {error && <p role="alert" className="text-muted">Не удалось подтвердить. Проверьте связь и попробуйте ещё раз.</p>}
      </div>}
    </Modal>
  );
}