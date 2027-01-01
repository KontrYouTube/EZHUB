import { useToast } from '@/ezhub/toast';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import {AdminError,desktopExitPinApi,type DesktopExitPinStatus} from '@/api';
import {Badge,Button,Input,Note,Section} from '@/ui';
import {formatLogTime} from '@/logDates';
import {desktopExitPinStatusOnly,validDesktopExitPin} from '@/desktopExitPinState';

type Mode='set'|'disable';
function safeError(err:unknown):string {
 const status=err instanceof AdminError?err.status:0;
 if(status===401)return 'Войдите в панель под администратором.';
 if(status===403)return 'Не удалось подтвердить пароль администратора или доступ запрещён.';
 if(status===400)return 'Проверьте код из пяти цифр и пароль администратора.';
 if(status===429)return 'Слишком много попыток. Попробуйте позже.';
 if(status===404)return 'Сервер пока не поддерживает этот способ выхода.';
 return 'Не удалось подтвердить изменение. Обновите статус перед повторной попыткой.';
}

/** The alternate desktop-exit secret is never shown in metadata or retained in persistent state. */
export function DesktopExitPinPanel():JSX.Element {
 const toast=useToast();
 const [state,setState]=useState<DesktopExitPinStatus|null>(null),[mode,setMode]=useState<Mode|null>(null);
 const [pin,setPin]=useState(''),[confirmation,setConfirmation]=useState(''),[password,setPassword]=useState('');
 const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
 const [statusError,setStatusError]=useState(''),[actionError,setActionError]=useState(''),[notice,setNotice]=useState('');
 const mounted=useRef(false),seq=useRef(0),mutation=useRef(false);
 const clearFields=useCallback(()=>{setPin('');setConfirmation('');setPassword('');},[]);
 const stop=useCallback(()=>{clearFields();setMode(null);},[clearFields]);
 const load=useCallback(async()=>{
  const id=++seq.current;setLoading(true);
  try{const r=await desktopExitPinApi.status();if(mounted.current&&seq.current===id){setState(desktopExitPinStatusOnly(r));setStatusError('');}}
  catch(e){if(mounted.current&&seq.current===id)setStatusError(safeError(e));}
  finally{if(mounted.current&&seq.current===id)setLoading(false);}
 },[]);
 useEffect(()=>{
  mounted.current=true;void load();
  const clear=()=>stop();
  window.addEventListener('pagehide',clear);window.addEventListener('pageshow',clear);
  return()=>{mounted.current=false;seq.current++;window.removeEventListener('pagehide',clear);window.removeEventListener('pageshow',clear);};
 },[load,stop]);
 function start(next:Mode){
  if(mutation.current||!state||statusError)return;
  clearFields();setActionError('');setNotice('');setMode(next);
 }
 const valid=Boolean(password)&&password.length<=64&&(mode==='disable'||(mode==='set'&&validDesktopExitPin(pin,confirmation)));
 async function submit(e:FormEvent){
  e.preventDefault();
  if(!mode||!valid||mutation.current||!state||statusError)return;
  const op=mode,enteredPin=pin,enteredPassword=password;
  mutation.current=true;seq.current++;setLoading(false);setBusy(true);setActionError('');setNotice('');
  // Wipe visible credential fields immediately, whether the authenticated request succeeds or fails.
  clearFields();
  try{
   const result=op==='set'?await desktopExitPinApi.set(enteredPin,enteredPassword):await desktopExitPinApi.disable(enteredPassword);
   if(mounted.current){setState(desktopExitPinStatusOnly(result));setMode(null);setStatusError('');setNotice(op==='set'?'Код выхода установлен.':'Выход по коду отключён.');toast(op==='set'?'PIN выхода сохранён':'PIN выхода отключён','success');}
  }catch(e){if(mounted.current){setActionError(safeError(e));toast('Не удалось изменить PIN выхода','error');}}
  finally{mutation.current=false;if(mounted.current){setBusy(false);void load();}}
 }
 return <Section title="PIN выхода на рабочий стол" actions={<Button variant="secondary" size="sm" disabled={busy||loading} onClick={()=>void load()}>Обновить статус</Button>}>
   <p className="text-sm text-muted">Дополнительный способ выйти из ClubShell на обычный рабочий стол Windows на всех игровых ПК. PIN не заменяет вход администратора в панель, не выдаёт права Windows и не разрешает скачивания. Обычный выход с учётными данными администратора продолжает работать.</p>
   <div className="mt-4 flex flex-wrap items-center gap-3" aria-live="polite">
    {state?<><Badge tone={state.enabled?'live':'muted'}>{state.enabled?'Код включён':'Код отключён'}</Badge>
     {state.updatedAt&&<span className="text-xs text-muted">Изменён: {formatLogTime(state.updatedAt)} (время Астаны)</span>}
    </>:<span className="text-muted">Получение статуса…</span>}
   </div>
   {statusError&&<Note tone="err">{statusError}</Note>}
   {!mode&&state&&<div className="mt-4 flex flex-wrap gap-2"><Button disabled={busy||loading||!!statusError} onClick={()=>start('set')}>{state.enabled?'Изменить PIN':'Установить PIN'}</Button>
      {state.enabled&&<Button variant="secondary" disabled={busy||loading||!!statusError} onClick={()=>start('disable')}>Отключить PIN</Button>}
   </div>}
   {mode&&<form autoComplete="off" className="mt-5 grid max-w-lg gap-3 rounded-lg border border-accent/15 bg-bg/40 p-4" onSubmit={submit}>
     <h3 className="font-display text-hi">{mode==='set'?'Новый пятизначный PIN':'Подтвердить отключение PIN'}</h3>
     {mode==='set'&&<>
      <label className="flex flex-col gap-2 text-sm text-muted">PIN из пяти цифр
        <Input type="password" inputMode="numeric" pattern="[0-9]{5}" minLength={5} maxLength={5} autoComplete="off" aria-label="Новый PIN" value={pin} onChange={e=>setPin(e.target.value)} required disabled={busy}/>
      </label>
      <label className="flex flex-col gap-2 text-sm text-muted">Повторить PIN
        <Input type="password" inputMode="numeric" pattern="[0-9]{5}" minLength={5} maxLength={5} autoComplete="off" aria-label="Повторить PIN" value={confirmation} onChange={e=>setConfirmation(e.target.value)} required disabled={busy}/>
      </label>
      {pin&&confirmation&&!validDesktopExitPin(pin,confirmation)&&<p role="status" className="text-xs text-muted">Введите одинаковый код из ровно пяти цифр.</p>}
     </>}
     <label className="flex flex-col gap-2 text-sm text-muted">Текущий пароль администратора
      <Input type="password" autoComplete="off" aria-label="Текущий пароль администратора" maxLength={64} value={password} onChange={e=>setPassword(e.target.value)} required disabled={busy}/>
     </label>
     <p className="text-xs text-muted">Пароль нужен для подтверждения изменения. PIN не отображается после сохранения.</p>
     <div className="flex flex-wrap gap-2"><Button type="submit" variant={mode==='disable'?'danger':'primary'} disabled={!valid||busy||!!statusError}>{busy?'Подтверждение…':mode==='set'?'Сохранить PIN':'Подтвердить отключение'}</Button><Button variant="secondary" type="button" onClick={()=>{stop();setActionError('');}} disabled={busy}>Отмена</Button></div>
   </form>}
   {actionError&&<Note tone="err">{actionError}</Note>}{notice&&<Note tone="ok">{notice}</Note>}
 </Section>;
}
