/** In-game ClubShell panel: running programs, administrator call and return to shell. No financial or session timer requests. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { api } from '@/lib/tauri';
import { describeError } from '@/store/notifications';
import { RunningStrip } from '@/screens/Desktop/RunningStrip';

const IDLE_HIDE_MS = 15_000;
const svgProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const;
const BellIcon = () => <svg {...svgProps}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>;
const BackIcon = () => <svg {...svgProps}><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z" /></svg>;
const CloseIcon = () => <svg {...svgProps}><path d="M6 6l12 12M18 6 6 18" /></svg>;

export function HudScreen({ onClose }: { onClose: () => void }): JSX.Element {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const idle = useRef<number | null>(null);
  const armIdle = useCallback(() => {
    if (idle.current !== null) window.clearTimeout(idle.current);
    idle.current = window.setTimeout(onClose, IDLE_HIDE_MS);
  }, [onClose]);

  useEffect(() => {
    armIdle();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else armIdle();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointermove', armIdle, { passive: true });
    window.addEventListener('pointerdown', armIdle, { passive: true });
    return () => {
      if (idle.current !== null) window.clearTimeout(idle.current);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', armIdle);
      window.removeEventListener('pointerdown', armIdle);
    };
  }, [armIdle, onClose]);

  const callAdmin = async (): Promise<void> => {
    setBusy(true);
    setNote(null);
    try {
      await api.system.callAdmin('help');
      setNote({ text: t('support.called'), tone: 'ok' });
    } catch (err) {
      setNote({ text: describeError(err), tone: 'err' });
    } finally {
      setBusy(false);
      armIdle();
    }
  };
  const back = async (): Promise<void> => {
    try {
      await api.kiosk.focus(true);
      onClose();
    } catch (err) {
      setNote({ text: describeError(err), tone: 'err' });
    }
  };

  return (
    <div className="fixed inset-0 flex items-end justify-center pb-[7vh]" onPointerDown={onClose}>
      <section role="dialog" aria-modal="true" aria-label={t('kiosk.hudTitle')}
        onPointerDown={(e) => e.stopPropagation()}
        className="anim-toast-in glass-strong relative flex w-[min(62rem,86vw)] items-center gap-6 rounded-xl py-4 pl-6 pr-4 text-text">
        <p className="font-display text-xl">{t('kiosk.hudTitle')}</p>
        <div className="ml-auto flex items-center gap-2">
          <Button variant="secondary" size="lg" autoFocus icon={<BellIcon />} loading={busy} onClick={() => void callAdmin()}>{t('desktop.callAdmin')}</Button>
          <Button variant="secondary" size="lg" icon={<BackIcon />} onClick={() => void back()}>{t('kiosk.returnToShell')}</Button>
          <Button variant="ghost" size="lg" iconOnly aria-label={t('kiosk.hudHide')} title={t('kiosk.hudHide')} icon={<CloseIcon />} onClick={onClose} />
        </div>
        <RunningStrip variant="hud" onSwitched={onClose} className="glass-strong absolute bottom-[calc(100%+3rem)] left-0 right-0 rounded-xl p-3" />
        <div className="hud-label pointer-events-none absolute -top-8 left-6 flex items-center gap-3">
          <span>{t('kiosk.hudHint')}</span>
          {note && <span role="status" className={note.tone === 'ok' ? 'text-success' : 'text-danger'}>{note.text}</span>}
        </div>
      </section>
    </div>
  );
}
export default HudScreen;
