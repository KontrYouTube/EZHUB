import { useToast } from '@/ezhub/toast';
import { Skeleton } from '@/components/ui/skeleton';
import {useCallback,useEffect,useRef,useState,type FormEvent} from 'react';
import { AdminError,enrollmentKeysApi,type EnrollmentKeyMetadata } from '@/api';
import { Badge,Button,Note,PageHeader,Section,Table } from '@/ui';
import { OwnerPage } from '@/pages/ownerKit';
import {formatLogTime,logTimestamp} from '@/logDates';
import {metadataOnly,enrollmentStatusAt as statusAt,enrollmentSeatBlocked,canDiscardEnrollment,canRevokeEnrollment} from '@/enrollmentState';

const numbers=[1,2,3,4,5] as const;
const LABEL:Record<EnrollmentKeyMetadata['status'],string>={issued:'Не использован',pending:'Ожидает подтверждения',completed:'Подключён',expired:'Истёк',revoked:'Отозван',discarded:'Регистрация удалена'};
const TONE={issued:'accent',pending:'warn',completed:'live',expired:'muted',revoked:'muted',discarded:'muted'} as const;
// Do not forward server error text into this sensitive UI; the server alone authorizes these actions.
function safeError(error:unknown):string {
 const status=error instanceof AdminError?error.status:0;
 if(status===401||status===403)return 'Доступно только администратору.';
 if(status===409)return 'Место занято или для него уже есть действующий ключ. Обновите список.';
 if(status===404)return 'Ключ не найден или функция не поддерживается сервером.';
 if(status===429)return 'Слишком много запросов. Повторите позже.';
 return 'Не удалось подтвердить операцию. Обновите список ключей перед повторной попыткой.';
}
function sortRows(rows:EnrollmentKeyMetadata[]):EnrollmentKeyMetadata[]{
 return rows.slice().sort((a,b)=>logTimestamp(b.createdAt)-logTimestamp(a.createdAt)||(a.id>b.id?-1:a.id===b.id?0:1));
}
type Secret={key:string;id:string;number:number;expiresAt:string};

/** Admin-only, short-lived presentation. No key is saved to URL, storage, logs or the metadata list. */
export function EnrollmentKeysPanel({occupiedNumbers}:{occupiedNumbers:readonly number[]}):JSX.Element {
 const toast=useToast();
 const [items,setItems]=useState<EnrollmentKeyMetadata[]|null>(null),[number,setNumber]=useState<number|''>('');
 const [secret,setSecret]=useState<Secret|null>(null),[copyNote,setCopyNote]=useState('');
 const [listError,setListError]=useState(''),[actionError,setActionError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
 const [now,setNow]=useState(Date.now());
 const mounted=useRef(false),listSerial=useRef(0),mutation=useRef(false);
 const clearSecret=useCallback(()=>{setSecret(null);setCopyNote('');},[]);
 const load=useCallback(async()=>{
   const seq=++listSerial.current;
   try{
    const r=await enrollmentKeysApi.list();
    if(mounted.current&&seq===listSerial.current){setItems(sortRows(r.items.map(metadataOnly)));setListError('');setNow(Date.now());}
   }catch(e){if(mounted.current&&seq===listSerial.current)setListError(safeError(e));}
 },[]);
 useEffect(()=>{
   mounted.current=true;void load();
   const refresh=window.setInterval(()=>{if(!document.hidden&&!mutation.current)void load();},30000);
   const tick=window.setInterval(()=>setNow(Date.now()),1000);
   const hide=()=>clearSecret();
   const visible=()=>{if(!document.hidden)void load();};
   window.addEventListener('pagehide',hide);window.addEventListener('pageshow',hide);document.addEventListener('visibilitychange',visible);
   return()=>{mounted.current=false;listSerial.current++;window.clearInterval(refresh);window.clearInterval(tick);window.removeEventListener('pagehide',hide);window.removeEventListener('pageshow',hide);document.removeEventListener('visibilitychange',visible);};
 },[load,clearSecret]);
 useEffect(()=>{
  if(!secret)return;
  const entry=items?.find(x=>x.id===secret.id);
  if(logTimestamp(secret.expiresAt)<=now||(entry&&statusAt(entry,now)!=='issued'))clearSecret();
 },[secret,items,now,clearSecret]);
 const issueBlocked=(n:number)=>enrollmentSeatBlocked(n,occupiedNumbers,items??[],now);
 async function issue(e:FormEvent){
  e.preventDefault();
  if(number===''||!items||listError||mutation.current||secret||issueBlocked(number))return;
  mutation.current=true;setBusy(true);setActionError('');setNotice('');setCopyNote('');
  try{
   const r=await enrollmentKeysApi.issue(number);
   if(!mounted.current)return;
   listSerial.current++;
   setItems(old=>sortRows([metadataOnly(r.item),...(old??[]).filter(x=>x.id!==r.item.id)]));
   setSecret({key:r.key,id:r.item.id,number:r.item.number,expiresAt:r.item.expiresAt});setNumber('');toast('Ключ подключения создан','success','Скопируйте его в разделе ключей.');
  }catch(e){if(mounted.current){setActionError(safeError(e));toast('Не удалось создать ключ','error');}}
  finally{mutation.current=false;if(mounted.current){setBusy(false);void load();}}
 }
 async function revoke(item:EnrollmentKeyMetadata){
  if(mutation.current||!canRevokeEnrollment(item,Date.now())||!window.confirm('Отозвать ключ для EZ'+item.number+' и освободить только незавершённую регистрацию? Действующие компьютеры не отключаются.'))return;
  mutation.current=true;setBusy(true);setActionError('');setNotice('');
  try{
   const r=await enrollmentKeysApi.revoke(item.id);
   if(!mounted.current)return;
   listSerial.current++;
   setItems(old=>sortRows([metadataOnly(r.item),...(old??[]).filter(x=>x.id!==r.item.id)]));
   if(secret?.id===item.id)clearSecret();
   setNotice('Ключ отозван.');toast('Ключ отозван','success');
  }catch(e){if(mounted.current){setActionError(safeError(e));toast('Не удалось отозвать ключ','error');}}
  finally{mutation.current=false;if(mounted.current){setBusy(false);void load();}}
 }
 async function discard(item:EnrollmentKeyMetadata){
  if(mutation.current||!canDiscardEnrollment(item,Date.now())||
     !window.confirm('Удалить незавершённую регистрацию EZ'+item.number+'? Только неподтверждённое устройство без выданных учётных данных будет удалено. Действующие компьютеры не затрагиваются.'))return;
  mutation.current=true;setBusy(true);setActionError('');setNotice('');
  try{
   const r=await enrollmentKeysApi.discard(item.id);
   if(!mounted.current)return;
   listSerial.current++;
   setItems(old=>sortRows([metadataOnly(r.item),...(old??[]).filter(x=>x.id!==r.item.id)]));
   if(secret?.id===item.id)clearSecret();
   setNotice('Незавершённая регистрация удалена. Теперь можно выпустить новый ключ.');toast('Регистрация удалена','success');
  }catch(e){
   if(mounted.current)setActionError(e instanceof AdminError&&e.status===409
      ?'Запись уже изменилась или компьютер подтверждён. Сначала отзовите истёкший ключ и обновите список. Действующие компьютеры удалять нельзя.'
      :safeError(e));
  }finally{mutation.current=false;if(mounted.current){setBusy(false);void load();}}
 }
 async function copy(){
  if(!secret||logTimestamp(secret.expiresAt)<=Date.now())return;
  try{await navigator.clipboard.writeText(secret.key);if(mounted.current){setCopyNote('Ключ скопирован. Не передавайте его посторонним.');toast('Ключ скопирован','info','Не передавайте его посторонним.');}}
  catch{if(mounted.current){setCopyNote('Копирование недоступно. Выделите ключ и скопируйте вручную.');toast('Не удалось скопировать ключ','warning');}}
 }
 return <OwnerPage>
   <PageHeader title="Ключи подключения" caption="Регистрация нового игрового ПК" actions={<Button variant="secondary" size="sm" onClick={()=>void load()} disabled={busy}>Обновить</Button>}/>
   <Section title="Выпустить одноразовый ключ">
     <p className="text-sm text-muted">Выберите свободное место EZ1–EZ5. Ключ действует 15 минут, используется один раз и показывает секрет только при выдаче. После регистрации подтвердите новый ПК в разделе «Зал и устройства».</p>
     <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={issue}>
       <label className="flex flex-col gap-2 text-sm text-muted">Место
         <select aria-label="Место для ключа" value={number} disabled={busy||!!secret||items===null||!!listError} onChange={e=>setNumber(e.target.value?Number(e.target.value):'')} className="rounded-md border border-accent/20 bg-bg px-3 py-2 text-hi">
           <option value="">Выберите EZ1–EZ5</option>
           {numbers.map(n=><option key={n} value={n} disabled={issueBlocked(n)}>EZ{n}{occupiedNumbers.includes(n)?' · подключён':issueBlocked(n)?' · есть действующий ключ':''}</option>)}
         </select>
       </label>
       <Button type="submit" disabled={busy||!!secret||items===null||!!listError||number===''||issueBlocked(number)}>{busy?'Подождите…':'Создать ключ'}</Button>
     </form>
     {items!==null&&numbers.every(issueBlocked)&&<p className="mt-3 text-sm text-muted">Все места уже подключены или ожидают регистрации. Неиспользованный ключ можно отозвать ниже.</p>}
     {secret&&<div role="region" aria-label="Одноразовый секрет" className="mt-5 rounded-lg border border-accent/30 bg-accent/5 p-4">
       <p className="font-display text-hi">Ключ для EZ{secret.number}</p>
       <p className="my-2 text-sm text-muted">Скопируйте сейчас: после закрытия или перехода в другой раздел ключ нельзя будет снова увидеть. Действует до {formatLogTime(secret.expiresAt)} (время Астаны).</p>
       <code aria-label="Одноразовый ключ подключения" className="block break-all select-all rounded-md border border-accent/20 bg-bg p-3 font-mono text-sm text-hi">{secret.key}</code>
       <div className="mt-3 flex flex-wrap gap-2"><Button onClick={()=>void copy()}>Копировать ключ</Button><Button variant="secondary" onClick={clearSecret}>Закрыть ключ</Button></div>
       {copyNote&&<p role="status" className="mt-2 text-sm text-muted">{copyNote}</p>}
     </div>}
     {actionError&&<Note tone="err">{actionError}</Note>}{notice&&<Note tone="ok">{notice}</Note>}
   </Section>
   <Section title="История ключей">
     <p className="mb-3 text-sm text-muted">В списке только номер ПК, сроки и статус; само значение ключа не хранится в панели. Если регистрация не завершилась, отзовите истёкший ключ и удалите только незавершённую запись.</p>
     {listError&&<Note tone="err">{listError}</Note>}
     {items===null?<Skeleton role="status" aria-label="Загрузка ключей" className="h-20 w-full"/>:<Table rows={items} rowKey={k=>k.id} empty="Ключи ещё не выдавались" columns={[
       {key:'number',title:'ПК',render:k=><strong className="text-hi">EZ{k.number}</strong>},
       {key:'created',title:'Создан',render:k=>formatLogTime(k.createdAt)},
       {key:'expires',title:'Действует до',render:k=>formatLogTime(k.expiresAt)},
       {key:'status',title:'Статус',render:k=>{const s=statusAt(k,now);return <Badge tone={TONE[s]}>{LABEL[s]}</Badge>}},
       {key:'action',title:'Действия',render:k=><div className="flex flex-wrap gap-2">
        {canRevokeEnrollment(k,now)&&<Button variant="ghost" size="sm" disabled={busy||!!listError} onClick={()=>void revoke(k)}>Отозвать</Button>}
        {canDiscardEnrollment(k,now)&&<Button variant="danger" size="sm" disabled={busy||!!listError} onClick={()=>void discard(k)}>Удалить незавершённую регистрацию</Button>}
        {!canRevokeEnrollment(k,now)&&!canDiscardEnrollment(k,now)&&<span className="text-muted">—</span>}
       </div>},
     ]}/>}
   </Section>
 </OwnerPage>;
}
