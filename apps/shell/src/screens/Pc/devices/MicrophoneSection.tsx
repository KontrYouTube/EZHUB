import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SettingsSection, Toggle } from '@/components/settings/SettingsSection';
import { Button } from '@/components/ui/Button';
import { api, type PcMicrophones } from '@/lib/tauri';
import { useNotificationsStore } from '@/store';
import { MicrophoneTestButton } from './MicrophoneTestButton';

export function MicrophoneSection(): JSX.Element {
  const { t } = useTranslation();
  const [inputs, setInputs] = useState<PcMicrophones | null>(null);
  const [gain, setGain] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const pushError = useNotificationsStore((s) => s.pushError);

  const update = useCallback(async (operation: () => Promise<PcMicrophones>): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const next = await operation();
      setInputs(next);
      setGain(next.devices.find((d) => d.isDefault)?.level ?? null);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);
  useEffect(() => { void update(api.pc.microphones); }, [update]);

  const active = inputs?.devices.find((d) => d.isDefault);
  const devices = inputs?.devices ?? [];
  const change = (operation: () => Promise<PcMicrophones>): void => {
    void update(async () => {
      try {
        return await operation();
      } catch (e) {
        pushError(e, t('microphone.title'));
        // A partial native failure may have applied a setting. Show actual state.
        const state = await api.pc.microphones();
        return state;
      }
    });
  };

  return (
    <SettingsSection title={t('microphone.title')} description={t('microphone.hint')}>
      {failed && <p role="alert" className="text-sm text-muted">{t('pcSettings.unavailable')}</p>}
      {!failed && inputs === null && <p className="text-sm text-muted" aria-live="polite">{t('microphone.loading')}</p>}
      {inputs !== null && devices.length === 0 && <p className="text-sm text-muted">{t('microphone.none')}</p>}
      {devices.length > 0 && (
        <>
          <div role="radiogroup" aria-label={t('microphone.title')} className="grid gap-2">
            {devices.map((d) => (
              <button
                key={d.id}
                type="button"
                role="radio"
                aria-checked={d.isDefault}
                data-nav="true"
                disabled={busy || failed || !inputs?.canSwitch || d.isDefault}
                className={`focus-ring choice flex w-full min-w-0 flex-col rounded-lg px-3 py-3 text-left disabled:cursor-not-allowed ${d.isDefault ? 'choice-on' : ''}`}
                onClick={() => change(() => api.pc.selectMicrophone(d.id))}
              >
                <span className="w-full truncate text-base font-semibold" translate="no">{d.name}</span>
                {d.isDefault && <span className="text-sm text-accent">{t('pcSettings.outputDefault')}</span>}
              </button>
            ))}
          </div>
          {!inputs?.canSwitch && <p className="text-sm text-muted">{t('microphone.readOnly')}</p>}
          {active && gain !== null && (
            <>
              <label className="flex min-w-0 items-center gap-3">
                <span className="text-sm">{t('microphone.gain')}</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  data-nav="true"
                  aria-label={t('microphone.gain')}
                  disabled={busy || failed}
                  className="focus-ring h-3 min-w-0 flex-1 cursor-pointer rounded-full"
                  value={gain}
                  onChange={(event) => setGain(Number(event.target.value))}
                />
                <span className="tnum text-sm text-muted">{gain}%</span>
              </label>
              <Button variant="secondary" disabled={busy || failed || gain === active.level} onClick={() =>
                change(() => api.pc.setMicrophone(active.id, { level: gain }))
              }>{t('microphone.apply')}</Button>
            </>
          )}
          {active?.muted !== null && active?.muted !== undefined && (
            <Toggle label={t('microphone.mute')} checked={active.muted} disabled={busy || failed} onChange={(muted) =>
              change(() => api.pc.setMicrophone(active.id, { muted }))
            } />
          )}
        </>
      )}
      <MicrophoneTestButton />
      <Button variant="ghost" disabled={busy} onClick={() => void update(api.pc.microphones)}>
        {t('pcSettings.refresh')}
      </Button>
    </SettingsSection>
  );
}
