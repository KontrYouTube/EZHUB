import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { invoke, uuid, isShellApiError } from '@/lib/tauri';
import { useAuthStore } from '@/store/auth';
import { useSessionStore } from '@/store/session';
import { useNotificationsStore } from '@/store/notifications';
import { readSupportSnapshot, sameSupportScope, SupportChatGate, supportAttempt, supportText, SUPPORT_TEXT_MAX, type SupportChatScope, type SupportChatSnapshot, type SupportMessage, SupportUnreadTracker, SupportClosedPoll } from './supportChat';

const POLL_MS = 2_500;
const ERROR_POLL_MS = 5_000;

function currentScope(): SupportChatScope | null {
  const auth = useAuthStore.getState();
  const { session, state } = useSessionStore.getState();
  const { agentConnected, serverConnectivity } = useNotificationsStore.getState();
  if (!auth.user || auth.status === 'loading' || state !== 'active' || !session ||
      session.userId !== auth.user.id || !agentConnected || serverConnectivity !== 'online') return null;
  return { userId: auth.user.id, sessionId: session.id };
}

const ChatIcon = <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-3 3v-5A7.5 7.5 0 0 1 4 5.5 7.5 7.5 0 0 1 9.5 3h3A7.5 7.5 0 0 1 20 10.5z" />
  <path d="M8 10h8M8 14h5" />
</svg>;

function SupportChatPanel({ scope, close, onSnapshot }: { scope:SupportChatScope; close:()=>void; onSnapshot:(snapshot:SupportChatSnapshot)=>void }): JSX.Element {
  const { t } = useTranslation();
  const gate = useRef<SupportChatGate | null>(null);
  const work = useRef<'list'|'send'|null>(null);
  const pending = useRef<{id:string;text:string}|null>(null);
  const draftRef = useRef('');
  const [draft,setDraft] = useState('');
  const [messages,setMessages] = useState<SupportMessage[]>([]);
  const [available,setAvailable] = useState(false);
  const [busy,setBusy] = useState<'list'|'send'|null>(null);
  const [error,setError] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const eligible = (run: SupportChatGate): boolean => gate.current === run && run.valid(currentScope());

  const clear = (): void => {
    pending.current=null;
    draftRef.current='';
    setDraft('');
    setMessages([]);
    setAvailable(false);
  };

  const onFailure = (run: SupportChatGate, e: unknown): void => {
    if (!eligible(run)) return;
    setMessages([]); // No previously retrieved content remains visible while authorization is uncertain.
    setError(true);
    setAvailable(false);
    if (isShellApiError(e) && ['unauthorized','forbidden','sessionNotActive','policyDenied'].includes(e.code)) {
      run.revoke();
      gate.current=null;
      clear();
      close();
    }
  };

  useLayoutEffect(() => {
    const run = new SupportChatGate(scope);
    gate.current = run;
    work.current = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const revoke = (): void => {
      run.revoke();
      if (timer !== undefined) clearTimeout(timer);
      if (gate.current === run) {
        gate.current=null;
        clear();
        close();
      }
    };
    const check = (): void => {
      if (!run.valid(currentScope()) || document.hidden) revoke();
    };
    // Synchronous store callbacks latch even a transient lock/logout/reconnect before React renders.
    const unsubscribe = [
      useAuthStore.subscribe(check), useSessionStore.subscribe(check), useNotificationsStore.subscribe(check),
    ];
    document.addEventListener('visibilitychange',check);
    if (!run.valid(currentScope()) || document.hidden) revoke();
    const poll = async (): Promise<void> => {
      if (!eligible(run)) return;
      let delay = POLL_MS;
      if (work.current === null) {
        work.current='list';
        setBusy('list');
        try {
          const raw = await invoke<unknown>('chat_support_list', {sessionId:run.scope.sessionId}, {signal:run.controller.signal,timeoutMs:8_000});
          const snapshot = readSupportSnapshot(run,currentScope(),raw);
          if (!eligible(run)) return;
          if (!snapshot) { revoke(); return; }
          setMessages(snapshot.messages);
          onSnapshot(snapshot);
          setAvailable(true);
          setError(false);
          // If an uncertain send was accepted, the next poll resolves it without a second submission.
          if (pending.current && snapshot.messages.some(m=>m.direction==='guest' && m.id===pending.current?.id)) {
            if (supportText(draftRef.current)===pending.current.text) {draftRef.current='';setDraft('');}
            pending.current=null;
          }
        } catch (e) { delay=ERROR_POLL_MS;onFailure(run,e); }
        finally {
          if (eligible(run)) {work.current=null;setBusy(null);}
        }
      }
      if (eligible(run)) timer=setTimeout(()=>void poll(),delay);
    };
    void poll();
    return () => {
      run.revoke();
      if (timer !== undefined) clearTimeout(timer);
      unsubscribe.forEach(stop=>stop());
      document.removeEventListener('visibilitychange',check);
      if (gate.current===run) gate.current=null;
      pending.current=null;
      draftRef.current='';
      work.current=null;
    };
  }, [scope.userId,scope.sessionId,close,onSnapshot]); // exact identity, not a changing timer/session object

  useLayoutEffect(()=>{if(list.current)list.current.scrollTop=list.current.scrollHeight;},[messages.length,messages.at(-1)?.id]);

  const send = async (): Promise<void> => {
    const run=gate.current, text=supportText(draftRef.current);
    if (!run || !eligible(run) || !available || work.current!==null || text===null) return;
    const attempt=supportAttempt(text,pending.current,uuid);
    pending.current=attempt;
    work.current='send';setBusy('send');
    try {
      const raw=await invoke<unknown>('chat_support_send',{sessionId:run.scope.sessionId,...attempt},{signal:run.controller.signal,timeoutMs:8_000});
      if (!eligible(run)) return;
      const snapshot=readSupportSnapshot(run,currentScope(),raw);
      if (!snapshot) {run.revoke();clear();close();return;}
      setMessages(snapshot.messages);
      onSnapshot(snapshot);
      pending.current=null;draftRef.current='';setDraft('');
      setError(false);
    } catch (e) {onFailure(run,e);}
    finally {if(eligible(run)){work.current=null;setBusy(null);field.current?.focus();}}
  };

  return (
    <Modal open onClose={close} title={t('supportChat.title')} description={t('supportChat.description')} size="md" initialFocusRef={field}>
      <div ref={list} role="log" aria-label={t('supportChat.title')} aria-live="polite" className="mb-4 flex h-[min(43vh,22rem)] flex-col gap-2 overflow-y-auto rounded-lg bg-bg/30 p-3">
        {messages.length===0 && <p className="m-auto text-center text-muted">{t(error?'supportChat.unavailable':available?'supportChat.empty':'supportChat.loading')}</p>}
        {messages.map(m=>(
          <div key={m.id} className={`max-w-[90%] rounded-lg px-3 py-2 ${m.direction==='guest'?'ml-auto bg-primary/20':'mr-auto bg-text/10'}`}>
            <div className="mb-1 text-xs text-muted">{t(m.direction==='guest'?'supportChat.you':'supportChat.admin')} · {new Date(m.at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}</div>
            <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.text}</p>
          </div>
        ))}
      </div>
      {error && <p role="status" className="mb-2 text-sm text-muted">{t('supportChat.retry')}</p>}
      <form className="flex items-end gap-2" onSubmit={e=>{e.preventDefault();void send();}}>
        <textarea ref={field} aria-label={t('supportChat.placeholder')} placeholder={t('supportChat.placeholder')} maxLength={SUPPORT_TEXT_MAX} data-nav="true" autoComplete="off"
          className="focus-ring min-h-20 flex-1 resize-none rounded-md bg-bg/50 p-3" value={draft} disabled={busy==='send'}
          onChange={e=>{draftRef.current=e.target.value;setDraft(e.target.value);}} />
        <Button type="submit" loading={busy==='send'} disabled={!available||busy!==null||supportText(draft)===null}>{t('supportChat.send')}</Button>
      </form>
      <span className="mt-1 block text-right text-xs text-muted">{draft.length}/{SUPPORT_TEXT_MAX}</span>
    </Modal>
  );
}

/** Mounted only for the current active guest's local session. No message previews in toasts. */
export function SupportChatButton({ userId, sessionId }: SupportChatScope): JSX.Element {
  const {t}=useTranslation();
  const [open,setOpen]=useState(false);
  const [unread,setUnread]=useState(0);
  const tracker=useRef(new SupportUnreadTracker());
  const closedPoll=useRef(new SupportClosedPoll());
  const close=useCallback(()=>setOpen(false),[]);
  const scope={userId,sessionId};
  const toastId='support-chat-reply:'+userId+':'+sessionId;
  const online=useNotificationsStore(s=>s.agentConnected && s.serverConnectivity==='online');
  const dismiss=useCallback(()=>{
    const notifications=useNotificationsStore.getState();
    if(notifications.toasts.some(toast=>toast.id===toastId))notifications.dismiss(toastId);
  },[toastId]);
  const onSnapshot=useCallback((snapshot:SupportChatSnapshot)=>{
    if(snapshot.sessionId!==sessionId || !sameSupportScope({userId,sessionId},currentScope()))return;
    tracker.current.observe(snapshot.messages,true);
    closedPoll.current.observe(snapshot.messages,performance.now());
    setUnread(0);
    dismiss();
  },[userId,sessionId,dismiss]);

  useLayoutEffect(()=>{
    // The open panel already owns the authenticated poll. Switch to a quiet, bounded poll only while closed.
    if(open){dismiss();return;}
    const exactScope={userId,sessionId};
    let run:SupportChatGate|null=null, timer:ReturnType<typeof setTimeout>|undefined;
    let disposed=false, refused=false;
    const stop=():void=>{
      if(timer!==undefined)clearTimeout(timer);
      timer=undefined;
      run?.revoke();
      run=null;
    };
    const eligible=(g:SupportChatGate):boolean=>!disposed && run===g && !document.hidden && g.valid(currentScope());
    const hide=():void=>{setUnread(0);dismiss();};
    const poll=async(g:SupportChatGate):Promise<void>=>{
      if(!eligible(g))return;
      let delay=60_000;
      try{
        const raw=await invoke<unknown>('chat_support_list',{sessionId:g.scope.sessionId},{signal:g.controller.signal,timeoutMs:8_000});
        if(!eligible(g))return;
        const snapshot=readSupportSnapshot(g,currentScope(),raw);
        if(!snapshot){refused=true;stop();hide();return;}
        const next=tracker.current.observe(snapshot.messages,false);
        delay=closedPoll.current.observe(snapshot.messages,performance.now());
        setUnread(next.unread);
        if(next.newUnread>0) {
          useNotificationsStore.getState().push({id:toastId,title:t('supportChat.newReply'),body:t('supportChat.openChatHint'),level:'info',ttlSec:8});
        } else if(next.unread===0) dismiss();
      }catch(e){
        if(!eligible(g))return;
        hide();
        if(isShellApiError(e)&&['unauthorized','forbidden','sessionNotActive','policyDenied'].includes(e.code)){
          refused=true;stop();return;
        }
        delay=closedPoll.current.failureDelay();
      }
      if(eligible(g))timer=setTimeout(()=>void poll(g),delay);
    };
    const check=():void=>{
      if(disposed)return;
      if(document.hidden||!sameSupportScope(exactScope,currentScope())){
        stop();hide();return;
      }
      if(run===null&&!refused){
        const g=new SupportChatGate(exactScope);
        run=g;void poll(g);
      }
    };
    // Synchronous subscriptions latch logout/lock/connectivity changes before a late reply can be shown.
    const unsubscribe=[
      useAuthStore.subscribe(check),useSessionStore.subscribe(check),
      useNotificationsStore.subscribe(s=>s.agentConnected&&s.serverConnectivity==='online',check),
    ];
    document.addEventListener('visibilitychange',check);
    check();
    return ()=>{
      disposed=true;stop();unsubscribe.forEach(fn=>fn());
      document.removeEventListener('visibilitychange',check);
      dismiss();
    };
  },[userId,sessionId,open,online,t,dismiss]);

  return <>
    <Button variant="ghost" icon={ChatIcon} className="relative h-10 !gap-1 !px-2 text-muted hover:text-text" title={t('supportChat.title')}
      aria-label={t('supportChat.title')} aria-haspopup="dialog" aria-expanded={open} disabled={!online}
      onClick={()=>{if(sameSupportScope(scope,currentScope()))setOpen(true);}}>
      <span className="hidden xl:inline">{t('supportChat.title')}</span>
      {!open&&unread>0&&<span data-testid="support-chat-unread" aria-label={t('supportChat.unread',{count:unread})}
        className="absolute -right-1 -top-1 min-w-4 rounded-full bg-primary px-1 text-center text-[10px] font-semibold text-bg">{unread}</span>}
    </Button>
    {open && <SupportChatPanel scope={scope} close={close} onSnapshot={onSnapshot}/>}
  </>;
}
