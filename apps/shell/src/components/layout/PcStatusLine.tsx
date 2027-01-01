import { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';
import { useTranslation } from 'react-i18next';
import type { PcInfo } from '@clubshell/contracts';
import { useAgentEvent, useKioskEvent } from '@/hooks/useTauriEvent';
import { api } from '@/lib/tauri';
import { syncServerTime } from '@/lib/time';
import { classifyClubStatus, formatInstalledVersion, type ClubLinkState, type LocalAgentLink } from '@/lib/privateClub';
import { useSettingsStore } from '@/store/settings';

const POLL_INTERVAL_MS = 5000;
const LINK_DEADLINE_MS = 12000;
type Snapshot = Pick<PcInfo, 'pc' | 'network' | 'agentVersion' | 'shellVersion'>;

function actualStatus(info: PcInfo): ClubLinkState {
  return info.connectionStatus ?? info.connectivity;
}

/** A compact lower-left device status, not a second HUD bar. Reads the Agent, never browser IP guessing. */
export function PcStatusLine(): JSX.Element {
  const { t } = useTranslation();
  const initial = useSettingsStore((s) => s.pcInfo);
  const kiosk = useSettingsStore((s) => s.kiosk);
  const [info, setInfo] = useState<Snapshot | null>(initial);
  const [agent, setAgent] = useState<LocalAgentLink>(
    kiosk ? (kiosk.agentConnected ? 'connected' : 'disconnected') : initial ? 'connected' : null,
  );
  const [server, setServer] = useState<ClubLinkState | null>(initial ? actualStatus(initial) : null);
  const lastSuccess = useRef(initial ? Date.now() : 0);
  const revision = useRef(0);
  const requestInFlight = useRef(false);

  useKioskEvent('connectivity', (event) => {
    revision.current += 1;
    setAgent(event.state === 'connecting' ? 'connecting' : event.connected ? 'connected' : 'disconnected');
    // The local link can recover before the server link: do not reuse an old green state.
    setServer(null);
  });
  useAgentEvent('sys.connectivity', (event) => {
    revision.current += 1;
    setAgent('connected');
    setServer(event.state);
    lastSuccess.current = Date.now();
  });

  useEffect(() => {
    let active = true;
    const refresh = async (): Promise<void> => {
      if (requestInFlight.current) {
        // A hung request must not keep a stale green indicator indefinitely.
        if (Date.now() - lastSuccess.current > LINK_DEADLINE_MS) setServer(null);
        return;
      }
      requestInFlight.current = true;
      const startedRevision = revision.current;
      try {
        const next = await api.system.pcInfo();
        if (!active) return;
        const old = useSettingsStore.getState().pcInfo;
        const newest = next.pc.number > 0 || !old || old.pc.number < 1 ? next : { ...next, pc: old.pc };
        setInfo(newest);
        useSettingsStore.setState({ pcInfo: newest });
        syncServerTime(next.serverTime);
        if (startedRevision === revision.current) {
          setAgent('connected');
          setServer(actualStatus(next));
          lastSuccess.current = Date.now();
        }
      } catch {
        if (active && startedRevision === revision.current) {
          setServer(null);
          // A failed Agent IPC read is unavailable, not permission to guess it is online.
          if (Date.now() - lastSuccess.current > LINK_DEADLINE_MS) setAgent('disconnected');
        }
      } finally {
        requestInFlight.current = false;
      }
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), POLL_INTERVAL_MS);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, []);

  const phase = classifyClubStatus(agent, server);
  const unknown = '—';
  const label = info?.pc.name?.trim() || unknown;
  return (
    <aside
      data-testid="pc-status-line"
      className="pointer-events-none fixed bottom-[calc(var(--vk-h,0px)+0.55rem)] left-[var(--gutter)] z-30 flex max-w-[calc(100vw-var(--gutter)*2)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-text/10 bg-bg/85 px-3 py-1.5 font-mono text-xs leading-tight text-muted backdrop-blur-sm"
      aria-label={t('privateClub.pcConnection')}
    >
      <span className="font-semibold text-text">{label}</span>
      <span>
        LAN&nbsp;<span className="text-text">{info?.network?.lanIpv4 ?? unknown}</span>
      </span>
      <span>
        Tailscale&nbsp;<span className="text-text">{info?.network?.tailscaleIpv4 ?? unknown}</span>
      </span>
      <span className="text-text" data-testid="installed-version">{formatInstalledVersion(info?.agentVersion, info?.shellVersion)}</span>
      <span
        role="status"
        aria-live="polite"
        className={clsx(
          'flex items-center gap-1.5 font-medium',
          phase === 'online' ? 'text-success' : phase === 'reconnecting' ? 'text-accent' : 'text-danger',
        )}
      >
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
        {t('privateClub.connection.' + phase)}
      </span>
    </aside>
  );
}
