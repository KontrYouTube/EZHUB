import { useCallback, useEffect, useRef, useState } from 'react';
import type { App } from '@clubshell/contracts';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { updateRunningAppCatalogue, useRunningPrograms } from '@/hooks/useRunningPrograms';
import { api } from '@/lib/tauri';
import { AppTile, useAppLaunch } from '@/screens/Apps/AppTile';
import { useNotificationsStore } from '@/store/notifications';

/** Private-club program shortcuts displayed in the original Games library. */
export function PrivateAppsSection(): JSX.Element {
  const { t } = useTranslation();
  const [apps, setApps] = useState<App[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { launchingId, launch } = useAppLaunch();
  const { programs } = useRunningPrograms();
  const pushError = useNotificationsStore((s) => s.pushError);

  const loadingRef = useRef(false);
  const load = useCallback(async (quiet = false) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (!quiet) setFailed(false);
    try {
      const catalogue = await api.apps.list();
      setFailed(false);
      setApps(catalogue);
      updateRunningAppCatalogue(catalogue);
    } catch (e) {
      if (!quiet) {
        setFailed(true);
        pushError(e, t('apps.title'));
      }
    } finally {
      loadingRef.current = false;
    }
  }, [pushError, t]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      if (!document.hidden) void load(true);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load]);

  return (
    <section aria-label={t('apps.title')} className="flex flex-col gap-3">
      <header className="flex min-h-11 items-center justify-between gap-3">
        <h2 className="font-display text-xl font-semibold tracking-tight text-text">{t('apps.title')}</h2>
        <Button variant="ghost" size="md" onClick={() => void load()}>
          {t(failed ? 'common.retry' : 'common.refresh')}
        </Button>
      </header>
      {failed ? (
        <p role="alert" className="glass rounded-xl p-5 text-sm text-muted">
          {t('common.tryAgain')}
        </p>
      ) : null}
      <div
        role="list"
        className="ez-launch-grid grid grid-cols-[repeat(auto-fill,minmax(clamp(170px,12vw,230px),1fr))] gap-[var(--gap)]"
      >
        {apps === null &&
          !failed &&
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} variant="rect" height="14rem" />)}
        {apps?.map((app) => (
          <div role="listitem" key={app.id}>
            <AppTile
              app={app}
              onLaunch={(a) => void launch(a)}
              launching={launchingId === app.id}
              disabled={launchingId !== null && launchingId !== app.id}
              running={programs.some((p) => p.kind === 'app' && p.id === app.id)}
            />
          </div>
        ))}
      </div>
    </section>
  );
}
