import { useToast } from '@/ezhub/toast';
import {useEffect,useState,type ReactNode} from 'react';
import {Button,Input,Panel} from '@/ui';
import {AdminError,clubApi,type ClubPolicy,type ClubSettings} from '@/api';
import {describe} from '@/errors';

type Catalog=Awaited<ReturnType<typeof clubApi.homeApps>>;
type Policy=ClubPolicy['policy'];
type Explorer=Policy['explorer'];
const windowsControls:[keyof Omit<Explorer,'blockedKeyCombos'>,string,string[]][]=[
 ['disableTaskManager','Запрет диспетчера задач',['Ctrl+Shift+Esc']],
 ['disableRun','Запрет окна «Выполнить»',['Win+R']],
 ['disableSettings','Запрет настроек и панели управления',['Win+I']],
 ['hideTaskbar','Скрыть панель задач',[]],
 ['disableAltTab','Запрет Alt+Tab',['Alt+Esc']],
 ['disableWinKey','Запрет клавиши Windows',['Ctrl+Esc','Win+R','Win+E','Win+I','Win+D','Win+L','Win+Tab']],
];
const keyCombos=['Ctrl+Shift+Esc','Ctrl+Esc','Win+R','Win+E','Win+I','Win+D','Win+L','Win+Tab','Alt+F4','Alt+Esc'];

function Toggle({label,active,busy,onChange}:{label:string;active:boolean;busy:boolean;onChange:()=>void}):JSX.Element{
 return <div className="flex items-center justify-between gap-3 border-b border-accent/10 py-3 last:border-0">
   <span>{label}</span><Button variant={active?'primary':'secondary'} aria-pressed={active} disabled={busy} onClick={onChange}>{active?'Вкл.':'Выкл.'}</Button>
 </div>;
}
export function HomeCatalogPolicy({policy,setPolicy,settings,name,setName,busy,setBusy,error,setError,saveName,fallback,policyOnly=false}:{
 policy:ClubPolicy|null;setPolicy:(p:ClubPolicy|null)=>void;settings:ClubSettings|null;
 name:string;setName:(s:string)=>void;busy:boolean;setBusy:(b:boolean)=>void;error:string;setError:(e:string)=>void;
 saveName:()=>Promise<void>;fallback:ReactNode;policyOnly?:boolean
}):JSX.Element{
 const toast=useToast();
 const [support,setSupport]=useState<boolean|null>(null),[catalog,setCatalog]=useState<Catalog|null>(null),[search,setSearch]=useState('');
 const [notice,setNotice]=useState(''),[attempt,setAttempt]=useState(0);
 useEffect(()=>{if(policyOnly)return;let mounted=true;void clubApi.homeApps().then(c=>{if(mounted){setCatalog(c);setSupport(true);}}).catch((e:unknown)=>{if(mounted){if(e instanceof AdminError&&e.status===404)setSupport(false);else{setSupport(true);setError(describe(e));}}});return()=>{mounted=false};},[attempt,setError,policyOnly]);
 async function toggleApp(id:string,enabled:boolean){
  if(!catalog||busy)return;setBusy(true);setError('');setNotice('');
  try{
    const latest=await clubApi.homeApps();
    setCatalog(await clubApi.saveHomeApp(id,enabled,latest.version));setPolicy(await clubApi.policy());
    setNotice(enabled?'Приложение добавлено в каталог.':'Приложение убрано из каталога.');toast(enabled?'Приложение добавлено':'Приложение убрано','success');
  }catch(e){setError(describe(e));toast('Не удалось изменить приложение','error');}finally{setBusy(false);}
 }
 async function savePolicy(change:(p:Policy)=>Policy){
  if(!policy||busy)return;
  setBusy(true);setError('');setNotice('');
  try{setPolicy(await clubApi.savePolicy(change(policy.policy)));setNotice('Политика сохранена. Клиент применит её при следующей синхронизации.');toast('Разрешения обновлены','success','ПК применят изменения при синхронизации.');}
  catch(e){setError(describe(e));toast('Не удалось сохранить разрешения','error');if(e instanceof AdminError&&e.status===409){try{setPolicy(await clubApi.policy());}catch{/* Keep the original conflict message. */}}}finally{setBusy(false);}
 }
 if(!policyOnly&&support===false)return <>{fallback}</>;
 if(!policyOnly&&support===null)return <Panel className="p-5 text-muted">Загрузка настроек каталога…</Panel>;
 if(!policyOnly&&!catalog)return <Panel className="p-5"><p role="alert" className="mb-3 text-danger-ink">{error||'Не удалось загрузить каталог'}</p><Button variant="secondary" onClick={()=>{setSupport(null);setAttempt(n=>n+1);}}>Повторить</Button></Panel>;
 const matches=catalog?.items.filter(a=>!a.enabled&&[a.title,a.exe].some(s=>s.toLowerCase().includes(search.trim().toLowerCase())))??[];
 return <div className={policyOnly ? "grid gap-4" : "grid gap-4 lg:grid-cols-2"}>
  {!policyOnly&&<Panel edge className="rounded-xl p-5">
   <h2 className="mb-2 font-display text-lg text-hi">Каталог приложений</h2>
   <p className="mb-4 text-sm text-muted">Добавляйте поддерживаемые лаунчеры из поиска. Путь установки определяется на ПК; удаление из каталога не удаляет программу с диска.</p>
   <h3 className="mb-2 text-sm font-semibold text-hi">Добавленные приложения</h3>
   {catalog?.items.some(a=>a.enabled)?catalog.items.filter(a=>a.enabled).map(a=><div key={a.id} className="flex items-center justify-between gap-3 border-b border-accent/10 py-3"><div><span>{a.title}</span><p className="text-xs text-muted">{a.exe}</p></div><Button variant="ghost" disabled={busy} onClick={()=>void toggleApp(a.id,false)}>Убрать</Button></div>):<p className="py-3 text-sm text-muted">Каталог пуст.</p>}
   <h3 className="mt-6 mb-2 text-sm font-semibold text-hi">Добавить вручную</h3>
   <Input aria-label="Поиск приложения" value={search} maxLength={100} onChange={e=>setSearch(e.target.value)} placeholder="Название или имя .exe"/>
   {matches.map(a=><div key={a.id} className="flex items-center justify-between gap-3 border-b border-accent/10 py-3"><div><span>{a.title}</span><p className="text-xs text-muted">{a.exe}</p></div><Button variant="secondary" disabled={busy} onClick={()=>void toggleApp(a.id,true)}>Добавить</Button></div>)}
   {matches.length===0&&<p className="mt-3 text-sm text-muted">Нет подходящих поддерживаемых приложений.</p>}
   <p className="mt-4 text-xs text-muted">Ограниченный каталог предотвращает удалённое добавление произвольного EXE, аргументов или команд. Отсутствующие программы помечаются на клиенте.</p>
  </Panel>}
  <Panel edge className="rounded-xl p-5">
   <h2 className="mb-3 font-display text-lg text-hi">Политики Windows</h2>
   <p className="mb-3 text-sm text-muted">Ограничения гостевой Windows (не основной ПК). Встроенные права администратора, Defender, UAC и блокировка опасных процессов не отключаются.</p>
   {policy&&<>
    {windowsControls.map(([key,label,combos])=><Toggle key={key} label={label} busy={busy} active={policy.policy.explorer[key]} onChange={()=>void savePolicy(p=>{
      const active=!p.explorer[key], blocked=p.explorer.blockedKeyCombos.filter(k=>!combos.includes(k));return {...p,explorer:{...p.explorer,[key]:active,blockedKeyCombos:active?[...new Set([...blocked,...combos])]:blocked}};
    })}/>)}
    <details className="mt-4 border border-accent/10 rounded-lg p-3"><summary className="text-sm cursor-pointer">Дополнительные сочетания клавиш</summary>{keyCombos.map(combo=><Toggle key={combo} label={'Блокировать '+combo} busy={busy} active={policy.policy.explorer.blockedKeyCombos.includes(combo)} onChange={()=>void savePolicy(p=>({...p,explorer:{...p.explorer,blockedKeyCombos:p.explorer.blockedKeyCombos.includes(combo)?p.explorer.blockedKeyCombos.filter(k=>k!==combo):[...p.explorer.blockedKeyCombos,combo]}}))}/>)}</details>
    <Toggle label="Разрешить USB-накопители" active={policy.policy.usb.allowStorage} busy={busy} onChange={()=>void savePolicy(p=>({...p,usb:{...p.usb,allowStorage:!p.usb.allowStorage}}))}/>
    <Toggle label="Разрешить виртуальную клавиатуру" active={policy.policy.kiosk.allowVirtualKeyboard} busy={busy} onChange={()=>void savePolicy(p=>({...p,kiosk:{...p.kiosk,allowVirtualKeyboard:!p.kiosk.allowVirtualKeyboard}}))}/>
   </>}
   {!policyOnly&&settings&&<div className="mt-6 flex flex-col gap-2"><label className="text-sm text-muted">Название клуба<Input value={name} maxLength={64} onChange={e=>setName(e.target.value)}/></label><Button variant="secondary" disabled={busy||!name.trim()} onClick={()=>void saveName()}>Сохранить название</Button></div>}
   {error&&<p role="alert" className="mt-3 text-danger-ink text-sm">{error}</p>}
   {notice&&<p role="status" className="mt-3 text-sm text-muted">{notice}</p>}
  </Panel>
 </div>;
}
