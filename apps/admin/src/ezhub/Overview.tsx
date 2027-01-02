import { useEffect, useMemo, useState } from 'react';
import { ArrowUpRightIcon, BellIcon, CircleOffIcon, MonitorCheckIcon, MonitorIcon, UsersIcon } from 'lucide-react';
import { remoteUpdatesApi, type HallPc, type PrivateEvent } from '@/api';
import { formatLogTime, logTimestamp } from '@/logDates';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function DashboardMetrics({ pcs, callCount, loading, unavailable }: {
  pcs: HallPc[]; callCount: number; loading: boolean; unavailable: boolean;
}) {
  const registered = pcs.filter(pc => pc.approved !== false);
  const metrics = [
    { name: 'Зарегистрировано', count: registered.length, Icon: MonitorIcon, color: 'text-primary' },
    { name: 'Занято', count: registered.filter(pc => pc.status === 'busy').length, Icon: UsersIcon, color: 'text-primary' },
    { name: 'Свободно', count: registered.filter(pc => pc.status === 'free').length, Icon: MonitorCheckIcon, color: 'text-success' },
    { name: 'Не в сети', count: registered.filter(pc => pc.status === 'offline').length, Icon: CircleOffIcon, color: 'text-muted-foreground' },
    { name: 'Открытые вызовы', count: callCount, Icon: BellIcon, color: 'text-warning' },
  ];
  return <section aria-label="Состояние клуба" data-ez-layout-grid="metrics" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
    {metrics.map(({ name, count, Icon, color }) => (
      <Card key={name} className="gap-2 rounded-xl py-4">
        <CardHeader className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-muted-foreground sm:text-sm">{name}</h2>
          <Icon aria-hidden="true" className={'size-4 shrink-0 ' + color} />
        </CardHeader>
        <CardContent className="text-3xl font-semibold tabular-nums tracking-tight">
          {loading ? <Skeleton aria-label="Загрузка" className="h-8 w-12" /> : unavailable ? "—" : <span data-ez-motion-value>{count}</span>}
        </CardContent>
      </Card>
    ))}
  </section>;
}

export function UpdatesSummary({ onOpen }: { onOpen: () => void }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    void remoteUpdatesApi.list().then(data => {
      if (active && data.enabled) {
        setCount(data.items.filter(item => item.status === 'ready' && logTimestamp(item.expiresAt) > Date.now()).length);
      }
    }).catch(() => { /* The updates page displays API errors and allows retrying. */ });
    return () => { active = false; };
  }, []);
  return count === null ? null : <Card className="flex-row flex-wrap items-center justify-between gap-3 px-4">
    <span className="font-medium">Доступные подписанные релизы: {count}</span>
    <Button type="button" variant="ghost" onClick={onOpen}>Центр обновлений <ArrowUpRightIcon /></Button>
  </Card>;
}

export function EventJournal({ events, error, labels, compact = false, onOpen, onReload }: {
  events: PrivateEvent[] | null; error: string; labels: Record<string, string>; compact?: boolean;
  onOpen?: () => void; onReload?: () => void;
}) {
  const [query, setQuery] = useState('');
  const [action, setAction] = useState('');
  const actions = useMemo(() => [...new Set(events?.map(event => event.action) ?? [])]
    .sort((a, b) => (labels[a] ?? a).localeCompare(labels[b] ?? b, 'ru')), [events, labels]);
  const search = query.trim().toLocaleLowerCase('ru');
  const filtered = compact ? events?.slice(0, 6) : events?.filter(event => {
    const haystack = [labels[event.action] ?? event.action, event.username, event.pcName, formatLogTime(event.at)]
      .join(' ').toLocaleLowerCase('ru');
    return (!action || event.action === action) && haystack.includes(search);
  });
  return <Card className="min-w-0">
    <CardHeader className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold">{compact ? 'Последние события' : 'Журнал событий'}</h2>
        <p className="text-xs text-muted-foreground">Время Астаны (UTC+5)</p>
      </div>
      {onOpen && <Button type="button" variant="ghost" onClick={onOpen}>Открыть журнал <ArrowUpRightIcon /></Button>}
    </CardHeader>
    <CardContent className="grid min-w-0 gap-3">
      {!compact && <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,16rem)]">
        <Input type="search" aria-label="Поиск событий" placeholder="Событие, аккаунт или ПК" value={query} onChange={event => setQuery(event.target.value)} />
        <select aria-label="Тип события" className="min-w-0 rounded-md border border-input bg-card px-2 text-sm"
          value={action} onChange={event => setAction(event.target.value)}>
          <option value="">Все события</option>
          {actions.map(value => <option key={value} value={value}>{labels[value] ?? value}</option>)}
        </select>
      </div>}
      {error && <Alert variant="destructive">
        <AlertDescription>Не удалось получить журнал: {error}</AlertDescription>
        {onReload && <Button type="button" variant="outline" onClick={onReload}>Повторить</Button>}
      </Alert>}
      {!filtered && !error && <div role="status" aria-label="Загрузка событий" className="grid gap-2">
        {[0, 1, 2].map(index => <Skeleton key={index} className="h-8 w-full" />)}
      </div>}
      {filtered?.length === 0 && <p className="py-4 text-sm text-muted-foreground">{events?.length ? 'События не найдены.' : 'Событий пока нет.'}</p>}
      {!!filtered?.length && <Table>
        <TableHeader><TableRow><TableHead>Время</TableHead><TableHead>Событие</TableHead><TableHead>Источник</TableHead></TableRow></TableHeader>
        <TableBody>{filtered.map(event => <TableRow key={event.id}>
          <TableCell className="tabular-nums text-muted-foreground">{formatLogTime(event.at)}</TableCell>
          <TableCell className="whitespace-normal font-medium">{labels[event.action] ?? event.action}</TableCell>
          <TableCell className="text-muted-foreground">{event.pcName ?? 'Панель'}{event.username && ' · ' + event.username}</TableCell>
        </TableRow>)}</TableBody>
      </Table>}
    </CardContent>
  </Card>;
}
