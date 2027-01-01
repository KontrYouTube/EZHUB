import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AdminError, newKey, supportChatApi, type PrivateAdminIdentity, type SupportChatDetail, type SupportChatThread } from '@/api';
import { useToast } from '@/ezhub/toast';
import { Button } from '@/ui';

const MAX_TEXT = 500;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validDate = (date: string) => typeof date === 'string' && Number.isFinite(Date.parse(date));
const validThread = (thread: SupportChatThread) => uuid.test(thread?.id) && uuid.test(thread?.pcId) &&
  Number.isInteger(thread.number) && thread.number >= 1 && thread.number <= 5 &&
  Number.isInteger(thread.unreadCount) && thread.unreadCount >= 0 && thread.unreadCount <= 50 && validDate(thread.latestAt);

function validateThreads(threads: SupportChatThread[]): SupportChatThread[] {
  if (!Array.isArray(threads) || threads.length > 5 || !threads.every(validThread) ||
      new Set(threads.map(thread => thread.id)).size !== threads.length)
    throw new Error('Invalid chat inbox');
  return threads;
}

function validateDetail(detail: SupportChatDetail, thread: SupportChatThread): SupportChatDetail {
  if (detail?.id !== thread.id || detail.pcId !== thread.pcId || detail.number !== thread.number ||
      !Array.isArray(detail.messages) || detail.messages.length > 50 ||
      !detail.messages.every(m => uuid.test(m?.id) && (m.direction === 'guest' || m.direction === 'staff') &&
        typeof m.text === 'string' && m.text.length <= MAX_TEXT && validDate(m.at)) ||
      new Set(detail.messages.map(m => m.id)).size !== detail.messages.length)
    throw new Error('Invalid chat thread');
  return detail;
}

interface Inbox {
  owner: PrivateAdminIdentity;
  threads: SupportChatThread[] | null;
  error: boolean;
}

/** One private-console poller. Neither guest data nor retry keys are persisted. */
export function useSupportChatInbox(staff: PrivateAdminIdentity | null, open: boolean) {
  const toast = useToast();
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const poll = useRef<() => void>(() => undefined);
  const isOpen = useRef(open);
  isOpen.current = open;
  const refresh = useCallback(() => poll.current(), []);

  useEffect(() => {
    if (!staff) { setInbox(null); return; }
    let active = true, timer: number | undefined, operation: AbortController | null = null;
    const prior = new Map<string, number>();
    const schedule = () => {
      window.clearTimeout(timer);
      if (active && !document.hidden) timer = window.setTimeout(run, isOpen.current ? 3000 : 8000);
    };
    const run = async () => {
      if (!active || operation || document.hidden) return;
      const controller = operation = new AbortController();
      try {
        const result = await supportChatApi.threads(controller.signal);
        if (!active || controller.signal.aborted) return;
        const threads = validateThreads(result.threads);
        for (const thread of threads) {
          if (thread.unreadCount > (prior.get(thread.id) ?? 0))
            toast('Новое сообщение от гостя', 'info', 'EZ' + thread.number);
        }
        prior.clear();
        for (const thread of threads) prior.set(thread.id, thread.unreadCount);
        setInbox({ owner: staff, threads, error: false });
      } catch {
        if (active && !controller.signal.aborted) setInbox({ owner: staff, threads: null, error: true });
      } finally {
        if (operation === controller) operation = null;
        schedule();
      }
    };
    const visibility = () => {
      if (document.hidden) {
        operation?.abort();
        window.clearTimeout(timer);
        // Do not leave a dialog or inbox rendered on a backgrounded desk.
        setInbox({ owner: staff, threads: null, error: false });
      } else void run();
    };
    poll.current = () => { window.clearTimeout(timer); void run(); };
    document.addEventListener('visibilitychange', visibility);
    void run();
    return () => {
      active = false;
      operation?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibility);
      poll.current = () => undefined;
    };
  }, [staff, toast]);
  useEffect(refresh, [open, refresh]);

  // Fail closed while switching staff. Stale asynchronous state may not be shown to a new login.
  const current = inbox?.owner === staff ? inbox : null;
  return {
    threads: current?.threads ?? null,
    error: current?.error ?? false,
    count: current?.threads?.reduce((sum, thread) => sum + thread.unreadCount, 0) ?? 0,
    refresh,
  };
}

function displayTime(at: string): string {
  return new Date(at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function SupportConversation({ thread, refresh }: { thread: SupportChatThread; refresh: () => void }) {
  const [detail, setDetail] = useState<SupportChatDetail | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [retry, setRetry] = useState(false);
  const lifecycle = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const sendInFlight = useRef<AbortController | null>(null);
  const attempt = useRef<{ id: string; text: string } | null>(null);
  const seen = useRef('');
  const messagesBox = useRef<HTMLDivElement>(null);
  const { id, pcId, number } = thread;

  useEffect(() => {
    const own = ++lifecycle.current;
    let timer: number | undefined;
    const run = async () => {
      if (own !== lifecycle.current || document.hidden || inFlight.current || sendInFlight.current) return;
      const controller = inFlight.current = new AbortController();
      try {
        const next = validateDetail(await supportChatApi.detail(id, controller.signal), { ...thread, id, pcId, number });
        if (own !== lifecycle.current || controller.signal.aborted) return;
        setDetail(next);
        if (!attempt.current) setError('');
        // A lost POST response may nevertheless have committed. Only clear the held ID if the server returned it.
        if (attempt.current && next.messages.some(m => m.direction === 'staff' && m.id === attempt.current?.id)) {
          attempt.current = null;
          setDraft('');
          setRetry(false);
        }
      } catch {
        if (own !== lifecycle.current || controller.signal.aborted) return;
        setDetail(null);
        setError('Диалог недоступен. Проверяем связь с ПК.');
        refresh();
      } finally {
        if (inFlight.current === controller) inFlight.current = null;
      }
    };
    const tick = () => { void run(); };
    const visibility = () => {
      if (document.hidden) {
        inFlight.current?.abort();
        sendInFlight.current?.abort();
        setDetail(null);
      } else void run();
    };
    timer = window.setInterval(tick, 2000);
    document.addEventListener('visibilitychange', visibility);
    void run();
    return () => {
      lifecycle.current++;
      inFlight.current?.abort();
      sendInFlight.current?.abort();
      inFlight.current = null;
      sendInFlight.current = null;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
    // A new session always has a new thread ID and remounts this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, pcId, number, refresh]);

  const newestGuestId = detail?.messages.filter(m => m.direction === 'guest').at(-1)?.id;
  useEffect(() => {
    if (!newestGuestId || document.hidden || newestGuestId === seen.current) return;
    const controller = new AbortController();
    void supportChatApi.seen(id, newestGuestId, controller.signal).then(() => {
      if (!controller.signal.aborted) {
        seen.current = newestGuestId;
        refresh();
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, [id, newestGuestId, detail, refresh]);

  const newestId = detail?.messages.at(-1)?.id;
  useEffect(() => {
    if (messagesBox.current) messagesBox.current.scrollTop = messagesBox.current.scrollHeight;
  }, [newestId]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!detail || detail.id !== id || sendInFlight.current || document.hidden) return;
    const text = draft.trim();
    if (!text || text.length > MAX_TEXT) return;
    const own = lifecycle.current;
    // Retain the exact body and id after a timeout. Polling may independently confirm the response.
    const message = attempt.current ?? (attempt.current = { id: newKey(), text });
    const controller = sendInFlight.current = new AbortController();
    inFlight.current?.abort();
    setSending(true);
    setError('');
    try {
      const response = validateDetail(await supportChatApi.reply(id, message.id, message.text, controller.signal), thread);
      if (own !== lifecycle.current || controller.signal.aborted) return;
      setDetail(response);
      if (response.messages.some(m => m.id === message.id && m.direction === 'staff')) {
        attempt.current = null;
        setDraft('');
        setRetry(false);
      } else {
        setRetry(true);
        setError('Подтверждение отправки ещё не получено.');
      }
      refresh();
    } catch (err) {
      if (own !== lifecycle.current) return;
      setRetry(true);
      if (!controller.signal.aborted) {
        setError('Не удалось подтвердить отправку. Повторите с тем же сообщением.');
        if (err instanceof AdminError && [401, 403, 404, 409].includes(err.status)) {
          setDetail(null);
          refresh();
        }
      }
    } finally {
      if (sendInFlight.current === controller) sendInFlight.current = null;
      if (own === lifecycle.current) {
        setSending(false);
        if (attempt.current) setRetry(true);
      }
    }
  }

  return <section className="flex min-h-[22rem] min-w-0 flex-col rounded-xl border border-accent/15 bg-bg p-4"
      aria-label={'Чат с EZ' + number}>
    <h2 className="mb-3 font-display text-lg text-hi">EZ{number} · Диалог с гостем</h2>
    <div className="mb-3 max-h-[52vh] min-h-[12rem] flex-1 space-y-2 overflow-y-auto pr-1" ref={messagesBox}
      role="log" aria-label="Сообщения">
      {!detail ? <p role="status" className="text-sm text-muted">Загрузка актуального диалога…</p>
        : detail.messages.length === 0 ? <p className="text-sm text-muted">Сообщений пока нет.</p>
        : detail.messages.map(message => <article key={message.id}
            className={'max-w-[90%] rounded-lg border border-accent/10 px-3 py-2 '+
              (message.direction === 'staff' ? 'ml-auto bg-primary/10' : 'mr-auto bg-muted/20')}>
          <div className="mb-1 flex flex-wrap justify-between gap-2 text-xs text-muted">
            <span>{message.direction === 'guest' ? 'Гость' : 'Администратор'}</span>
            <time dateTime={message.at}>{displayTime(message.at)}</time>
          </div>
          <p className="whitespace-pre-wrap break-words text-sm text-hi">{message.text}</p>
        </article>)}
    </div>
    <form className="grid gap-2" onSubmit={event => void submit(event)}>
      <label className="grid gap-1 text-sm text-muted">
        Ответ гостю
        <textarea value={draft} onChange={event=>setDraft(event.target.value)} maxLength={MAX_TEXT}
          rows={3} autoComplete="off" disabled={!detail || sending || retry}
          className="w-full resize-y rounded-lg border border-accent/20 bg-bg px-3 py-2 text-sm text-hi"
          placeholder="Введите текст…" />
      </label>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted">{draft.length}/{MAX_TEXT}</span>
        <Button type="submit" disabled={!detail || sending || !draft.trim()}>
          {sending ? 'Отправляем…' : retry ? 'Повторить отправку' : 'Отправить'}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-danger-ink">{error}</p>}
    </form>
  </section>;
}

export function SupportChatPanel({ threads, error, refresh }: {
  threads: SupportChatThread[] | null;
  error: boolean;
  refresh: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = threads?.find(thread => thread.id === selectedId);
  useEffect(() => {
    if (threads && selectedId && !selected) setSelectedId(null);
  }, [threads, selected, selectedId]);

  return <section className="min-w-0 space-y-3">
    <header>
      <h1 className="text-2xl font-semibold tracking-tight">Чаты с гостями</h1>
      <p className="mt-1 text-sm text-muted">Каждый диалог доступен только в текущей игровой сессии соответствующего ПК.</p>
    </header>
    {error && <p role="alert" className="text-sm text-danger-ink">Чаты недоступны. <Button variant="ghost" onClick={refresh}>Повторить</Button></p>}
    <div className="grid min-w-0 gap-3 md:grid-cols-[minmax(11rem,16rem)_minmax(0,1fr)]">
      <nav className="min-w-0 rounded-xl border border-accent/15 p-3" aria-label="Диалоги по ПК">
        {!threads ? <p role="status" className="text-sm text-muted">Загрузка диалогов…</p>
          : threads.length === 0 ? <p className="text-sm text-muted">Нет активных диалогов.</p>
          : threads.map(thread => <button type="button" key={thread.id}
              onClick={()=>setSelectedId(thread.id)} aria-pressed={thread.id === selectedId}
              className={'mb-1 flex w-full items-center gap-2 rounded-lg p-2.5 text-left text-sm hover:bg-accent/10 '+
                (thread.id === selectedId ? 'bg-primary/10 text-primary' : 'text-hi')}>
            <span className="min-w-0 flex-1 font-medium">EZ{thread.number}</span>
            {!!thread.unreadCount && <span aria-label={'Непрочитано: '+thread.unreadCount}
              className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{thread.unreadCount}</span>}
          </button>)}
      </nav>
      {selected ? <SupportConversation key={selected.id} thread={selected} refresh={refresh}/>
        : <p className="rounded-xl border border-accent/15 p-6 text-sm text-muted">Выберите текущий диалог для ответа.</p>}
    </div>
  </section>;
}
