import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { hasToken } from '@/api';
import { CheckCircle2, AlertCircle, AlertTriangle, Info, X } from 'lucide-react';

export type ToastTone = 'success' | 'error' | 'warning' | 'info';
type ToastData = { id: number; title: string; tone: ToastTone; detail?: string };
type Notify = (title: string, tone?: ToastTone, detail?: string) => void;
const ToastContext = createContext<Notify>(() => {});
export const useToast = () => useContext(ToastContext);
const icons = { success: CheckCircle2, error: AlertCircle, warning: AlertTriangle, info: Info };
const lifetime = { success: 6500, error: 0, warning: 10000, info: 8000 };

function ToastCard({ toast, remove }: { toast: ToastData; remove: (id: number) => void }) {
  const [leaving, setLeaving] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(lifetime[toast.tone]);
  const close = useCallback(() => setLeaving(true), []);
  useEffect(() => {
    if (leaving || hovered || focused || !remaining.current) return;
    const start = Date.now();
    const timer = window.setTimeout(close, remaining.current);
    return () => { window.clearTimeout(timer); remaining.current = Math.max(1, remaining.current - (Date.now() - start)); };
  }, [leaving, hovered, focused, close]);
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => remove(toast.id), 180);
    return () => window.clearTimeout(timer);
  }, [leaving, remove, toast.id]);
  const Icon = icons[toast.tone];
  return <article data-ez-toast data-tone={toast.tone} data-leaving={leaving || undefined}
    className="ez-toast" onMouseEnter={()=>setHovered(true)} onMouseLeave={()=>setHovered(false)}
    onFocusCapture={()=>setFocused(true)} onBlurCapture={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setFocused(false)}}>
    <div className="ez-toast-icon" aria-hidden="true"><Icon size={20}/></div>
    <div className="ez-toast-copy" role={toast.tone==='error'?'alert':'status'} aria-atomic="true">
      <strong>{toast.title}</strong>{toast.detail&&<p>{toast.detail}</p>}
    </div>
    <button type="button" className="ez-toast-close" aria-label="Закрыть уведомление" title="Закрыть уведомление" onClick={close}><X size={16}/></button>
    {lifetime[toast.tone]>0&&<div aria-hidden="true" className="ez-toast-timer" style={{animationDuration:lifetime[toast.tone]+'ms',animationPlayState:hovered||focused?'paused':'running'}}/>}
  </article>;
}

/** Transient, local-only feedback. Never persists values or carries credential data. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastData[]>([]);
  const serial = useRef(0);
  const notify = useCallback<Notify>((title, tone='info', detail) => {
    if (!hasToken() || !title.trim()) return;
    const item={id:++serial.current,title,tone,detail};
    setToasts(old=>[...old.filter(t=>t.title!==title||t.tone!==tone||t.detail!==detail).slice(-3),item]);
  },[]);
  const remove = useCallback((id:number)=>setToasts(old=>old.filter(t=>t.id!==id)),[]);
  useEffect(()=>{
    const reset=()=>setToasts([]);
    window.addEventListener('admin:signed-out',reset);
    window.addEventListener('pagehide',reset);
    return ()=>{window.removeEventListener('admin:signed-out',reset);window.removeEventListener('pagehide',reset)};
  },[]);
  return <ToastContext.Provider value={notify}>{children}
    {createPortal(<aside aria-label="Уведомления" className="ez-toast-stack">{toasts.map(toast=><ToastCard key={toast.id} toast={toast} remove={remove}/>)}</aside>,document.body)}
  </ToastContext.Provider>;
}
