import { useToast } from '@/ezhub/toast';
import { Progress, ProgressLabel, ProgressValue } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import {useCallback,useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {AdminError,remoteUpdatesApi,type HallPc,type RemoteUpdateRelease,type RemoteUpdateTarget,type RemoteUpdatesState} from '@/api';
import {Badge,Button,Note,PageHeader,Section,Sheet,Table} from '@/ui';
import {OwnerPage} from '@/pages/ownerKit';
import {formatLogTime} from '@/logDates';
import {readUpdateArchive} from '@/updateArchive';
import {UPDATE_CHUNK_BYTES,UPDATE_MAX_BYTES,MANIFEST_MAX_BYTES,SIGNATURE_MAX_BYTES,readPublisherManifest,manifestBase64,validSignature,sha256Hex,matchesMsiHeader,releaseMatches,bootstrapRequired,canStageRemote,compareRemoteVersions,canApplyRemote,canCancelRemote,activeRemoteTarget,reportedRemoteInstall} from '@/remoteUpdateState';

const releaseLabels={draft:'Черновик · не проверен',ready:'Проверен сервером',deleting:'Удаляется',retired:'Пакет удалён'} as const;
const targetLabels={queued:'Ожидает подготовки',downloading:'Скачивает',staged:'Подготовлен',waiting:'Ожидает локального подтверждения',applying:'Устанавливает',verified:'Версия подтверждена',failed:'Ошибка',canceled:'Отменено'} as const;
const targetTones={queued:'muted',downloading:'accent',staged:'accent',waiting:'warn',applying:'warn',verified:'live',failed:'danger',canceled:'muted'} as const;
const size=(n:number)=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:1}).format(n/(1024*1024))+' МБ';
function safeServerError(e:unknown):string{
 const status=e instanceof AdminError?e.status:0;
 if(status===401||status===403)return 'Действие доступно только администратору. Проверьте полномочия и подпись релиза.';
 if(status===400||status===422)return 'Сервер отклонил манифест, подпись, контрольные суммы или данные операции.';
 if(status===404)return 'Релиз, компьютер или функция не найдены. Обновите список.';
 if(status===409)return 'Состояние релиза или ПК изменилось либо достигнут лимит. Обновите список.';
 if(status===413)return 'Размер файла или блока превышает лимит сервера.';
 if(status===429)return 'Слишком много запросов. Попробуйте позже.';
 if(status===503)return 'Сервис подписанных обновлений выключен или недоступен.';
 return 'Не удалось подтвердить действие. Обновите список и проверьте состояние перед повторной попыткой.';
}
class UploadStopped extends Error{}
type TargetRow={id:string;number:number;pc?:HallPc;target?:RemoteUpdateTarget};

/** Upload only publisher-signed MSI releases. Never install an arbitrary file, URL or command. */
export function RemoteUpdatesPage({pcs}:{pcs:HallPc[]}):JSX.Element{
 const toast=useToast();
 const [releasesOpen,setReleasesOpen]=useState(false);
 const releaseTrigger=useRef<HTMLButtonElement>(null);
 const [state,setState]=useState<RemoteUpdatesState|null>(null),[selected,setSelected]=useState('');
 const [manifestFile,setManifestFile]=useState<File|null>(null),[sigFile,setSigFile]=useState<File|null>(null),[msiFile,setMsiFile]=useState<File|null>(null);
 const [uploadMode,setUploadMode]=useState<'archive'|'files'>('archive'),[archiveFile,setArchiveFile]=useState<File|null>(null);
 const archiveInput=useRef<HTMLInputElement>(null),archiveAbort=useRef<AbortController|null>(null);
 const [checked,setChecked]=useState<string[]>([]),[busy,setBusy]=useState(false),[uploading,setUploading]=useState(false);
 const [progress,setProgress]=useState<{label:string;done:number;total:number}|null>(null);
 const [listError,setListError]=useState(''),[actionError,setActionError]=useState(''),[notice,setNotice]=useState('');
 const mounted=useRef(false),serial=useRef(0),mutating=useRef(false),stopRequested=useRef(false),loading=useRef<number|null>(null);
 const manifestInput=useRef<HTMLInputElement>(null),sigInput=useRef<HTMLInputElement>(null),msiInput=useRef<HTMLInputElement>(null);
 const load=useCallback(async()=>{
  if(loading.current!==null)return;
  const seq=++serial.current;loading.current=seq;
  try{
   const s=await remoteUpdatesApi.list();
   if(mounted.current&&seq===serial.current){setState(s);setListError('');}
  }catch(e){if(mounted.current&&seq===serial.current)setListError(safeServerError(e));}
  finally{if(loading.current===seq)loading.current=null;}
 },[]);
 useEffect(()=>{
  mounted.current=true;void load();
  const timer=window.setInterval(()=>{if(!document.hidden&&!mutating.current)void load();},30000);
  const stop=()=>{stopRequested.current=true;archiveAbort.current?.abort();};
  window.addEventListener('pagehide',stop);
  return()=>{mounted.current=false;serial.current++;loading.current=null;stop();window.clearInterval(timer);window.removeEventListener('pagehide',stop);};
 },[load]);
 const release=state?.items.find(r=>r.id===selected)??state?.items.find(r=>r.status==='ready')??state?.items.find(r=>r.status==='draft')??null;
 useEffect(()=>{setChecked([]);},[release?.id]);
 const rows=useMemo<TargetRow[]>(()=>{
  const map=new Map<string,TargetRow>();
  for(const pc of pcs.filter(p=>p.approved===true&&p.number>=1&&p.number<=5))map.set(pc.id,{id:pc.id,number:pc.number,pc});
  for(const target of release?.targets??[]){const r=map.get(target.pcId);if(r)r.target=target;else map.set(target.pcId,{id:target.pcId,number:target.number,target});}
  return [...map.values()].sort((a,b)=>a.number-b.number||a.id.localeCompare(b.id));
 },[pcs,release]);
 const releaseActive=Boolean(release?.status==='ready'&&Date.parse(release.expiresAt)>Date.now());
 const stageEligible=(r:TargetRow)=>Boolean(state?.enabled&&release&&releaseActive&&r.pc&&canStageRemote(r.pc.agentVersion,r.pc.shellVersion,release.version)&&(!r.target||r.target.state==='failed'||r.target.state==='canceled')&&!state?.items.some(other=>other.id!==release.id&&other.targets.some(t=>t.pcId===r.id&&activeRemoteTarget(t.state))));
 const stageIds=rows.filter(r=>checked.includes(r.id)&&stageEligible(r)).map(r=>r.id);
 const names=(ids:string[])=>ids.map(id=>'EZ'+(rows.find(r=>r.id===id)?.number??'?')).join(', ');
 const supported=state?.enabled===true&&state.chunkSize===UPDATE_CHUNK_BYTES&&state.maxReleaseBytes>0&&state.maxReleaseBytes<=UPDATE_MAX_BYTES;
 function choose(id:string){setSelected(id);setChecked([]);}
 function merge(item:RemoteUpdateRelease){
  serial.current++;
  setState(old=>old?{...old,items:[item,...old.items.filter(x=>x.id!==item.id)]}:old);
 }
 function begin(){mutating.current=true;serial.current++;setBusy(true);setActionError('');setNotice('');}
 function finish(){mutating.current=false;if(mounted.current){setBusy(false);void load();}}
 function guard(){if(!mounted.current||stopRequested.current)throw new UploadStopped();}
 function resetUploadFiles(){setArchiveFile(null);setManifestFile(null);setSigFile(null);setMsiFile(null);if(archiveInput.current)archiveInput.current.value='';if(manifestInput.current)manifestInput.current.value='';if(sigInput.current)sigInput.current.value='';if(msiInput.current)msiInput.current.value='';}
 function stopUpload(){stopRequested.current=true;archiveAbort.current?.abort();}
 async function upload(e:FormEvent){
  e.preventDefault();
  if(!supported||!state||listError||mutating.current||(uploadMode==='archive'?!archiveFile:!manifestFile||!sigFile||!msiFile))return;
  let m=manifestFile,s=sigFile,p=msiFile;const limits=state,zip=archiveFile;
  begin();setUploading(true);stopRequested.current=false;setProgress({label:uploadMode==='archive'?'Распаковка архива в браузере…':'Проверка файлов и SHA-256…',done:0,total:1});
  let stage:'local'|'server'='local';
  try{
   if(uploadMode==='archive'){
    const controller=new AbortController();archiveAbort.current=controller;
    if(!zip||! /\.zip$/i.test(zip.name))throw Error('Выберите архив обновления в формате ZIP.');
    const files=await readUpdateArchive(zip,limits.maxReleaseBytes,controller.signal);guard();
    m=files.manifest;s=files.signature;p=files.msi;archiveAbort.current=null;
    setProgress({label:'Проверка файлов и SHA-256…',done:0,total:1});
   }
   if(!m||!s||!p)throw Error('Не выбраны файлы подписанного релиза.');
   if(!/\.json$/i.test(m.name)||m.size>MANIFEST_MAX_BYTES)throw Error('Выберите manifest.json, максимум 16 КБ.');
   if(!/\.(sig|txt)$/i.test(s.name)||s.size>SIGNATURE_MAX_BYTES)throw Error('Выберите файл manifest.sig с подписью издателя.');
   if(!/\.msi$/i.test(p.name)||p.size>limits.maxReleaseBytes||p.size>UPDATE_MAX_BYTES)throw Error('Выберите MSI-файл поддерживаемого размера.');
   const bytes=await m.arrayBuffer(),manifest=readPublisherManifest(bytes,limits.maxReleaseBytes),signature=(await s.text()).trim();
   if(!validSignature(signature))throw Error('Подпись манифеста должна быть в стандартном формате Base64. Приватный ключ загружать нельзя.');
   if(p.size!==manifest.size||!matchesMsiHeader(new Uint8Array(await p.slice(0,8).arrayBuffer())))throw Error('Файл MSI не соответствует размеру или формату в подписанном манифесте.');
   if((await sha256Hex(p))!==manifest.sha256.toLowerCase())throw Error('SHA-256 MSI не совпадает с подписанным манифестом.');
   const releaseId=await sha256Hex(m);guard();
   const signedManifest=manifestBase64(bytes);
   stage='server';setProgress({label:'Проверка подписи сервером…',done:0,total:manifest.chunkSha256.length});
   let item=limits.items.find(r=>releaseMatches(r,manifest,releaseId));
   if(!item){const created=await remoteUpdatesApi.create(signedManifest,signature);item=created.item;}
   guard();
   if(item.status!=='draft'||!releaseMatches(item,manifest,releaseId))throw Error('Манифест уже не соответствует выбранному черновику.');
   merge(item);choose(item.id);const id=item.id;
   const done=new Set(item.uploadedChunks);
   for(let index=0;index<manifest.chunkSha256.length;index++){
    guard();stage='local';const chunk=p.slice(index*UPDATE_CHUNK_BYTES,Math.min(p.size,(index+1)*UPDATE_CHUNK_BYTES),'application/octet-stream');
    if((await sha256Hex(chunk))!==manifest.chunkSha256[index]!.toLowerCase())throw Error('SHA-256 блока '+(index+1)+' не совпадает с манифестом.');
    guard();stage='server';
    if(!done.has(index)){const ack=await remoteUpdatesApi.chunk(id,index,chunk);guard();if(!ack.uploaded||ack.index!==index)throw Error('Сервер не подтвердил блок.');done.add(index);}
    setProgress({label:'Загрузка блоков · '+done.size+'/'+manifest.chunkSha256.length,done:done.size,total:manifest.chunkSha256.length});
   }
   guard();setProgress({label:'Итоговая проверка релиза сервером…',done:manifest.chunkSha256.length,total:manifest.chunkSha256.length});
   const result=await remoteUpdatesApi.finalize(id);guard();merge(result.item);
   setNotice(result.item.status==='ready'?'Релиз проверен сервером и готов к выборочной подготовке на ПК.':'Файл загружен, но релиз пока не подтверждён. Проверьте состояние.');
   toast(result.item.status==='ready'?'Релиз готов к отправке':'Проверка релиза ещё не завершена',result.item.status==='ready'?'success':'warning','ClubShell '+result.item.version);
   if(result.item.status==='ready'){
    resetUploadFiles();
   }
  }catch(err){
   if(stopRequested.current)err=new UploadStopped();
   if(mounted.current){if(err instanceof UploadStopped)setNotice('Дальнейшая передача остановлена. Уже отправленные блоки или проверка могли завершиться. Обновите статус; тот же черновик можно продолжить исходными файлами.');else setActionError(stage==='local'&&err instanceof Error?err.message:safeServerError(err));toast(err instanceof UploadStopped?'Загрузка остановлена':'Не удалось загрузить релиз',err instanceof UploadStopped?'warning':'error','Подробнее в разделе обновлений.');}
  }finally{archiveAbort.current=null;if(mounted.current){setUploading(false);setProgress(null);}finish();}
 }
 async function act(kind:'targets'|'apply'|'cancel',ids:string[]){
  if(!state?.enabled||!release||mutating.current||listError||ids.length===0)return;
  const targetRows=rows.filter(r=>ids.includes(r.id));
  if(targetRows.length!==ids.length||targetRows.some(r=>kind==='targets'?!stageEligible(r):kind==='apply'?(!releaseActive||!r.target||!canApplyRemote(state.canApply,r.target.state,r.target.applyAuthorized)):(!r.target||!canCancelRemote(r.target.state))))return;
  const label=kind==='targets'?'Подготовить подписанное обновление':kind==='apply'?'Разрешить установку только после завершения игровой сессии':'Отменить ещё не начатую установку';
  if(!window.confirm(label+' ClubShell '+release.version+' для '+names(ids)+'?'))return;
  begin();
  try{const r=await remoteUpdatesApi[kind](release.id,ids);if(mounted.current){merge(r.item);setChecked([]);toast(kind==='targets'?'Обновление отправлено на подготовку':kind==='apply'?'Установка разрешена':'Обновление отменено','success',names(ids));setNotice(kind==='targets'?'Запрос подготовки принят. Дождитесь статуса «Подготовлен».':kind==='apply'?'Разрешение выдано. ПК попробует установить релиз только в свободное время и при наличии проверенного установщика. Ожидайте подтверждения версии.':'Запрос отмены подтверждён сервером.');}}
  catch(e){if(mounted.current){setActionError(safeServerError(e));toast('Не удалось выполнить операцию обновления','error');}}finally{finish();}
 }
 async function remove(item:RemoteUpdateRelease){
  if(!supported||mutating.current||listError||!['draft','ready','deleting'].includes(item.status)||item.targets.some(t=>activeRemoteTarget(t.state)))return;
  if(!window.confirm('Удалить пакет '+item.version+' с сервера? Установленные программы на ПК не изменятся.'))return;
  begin();
  try{const r=await remoteUpdatesApi.remove(item.id);if(mounted.current){merge(r.item);if(r.item.status==='retired'&&release?.id===item.id)choose('');setNotice(r.item.status==='retired'?'Пакет удалён.':'Сервер принял запрос удаления пакета.');toast(r.item.status==='retired'?'Релиз удалён':'Запрос удаления принят','success','ClubShell '+item.version);}}
  catch(e){if(mounted.current){setActionError(safeServerError(e));toast('Не удалось удалить релиз','error');}}finally{finish();}
 }
 return <OwnerPage>
  <PageHeader title="Обновления ClubShell" caption="Подписанные MSI-релизы и выборочное обновление" actions={<Button size="sm" variant="secondary" onClick={()=>void load()} disabled={busy}>Обновить статус</Button>}/>
  {listError&&<Note tone="err">{listError}</Note>}
  {state===null?<Skeleton role="status" aria-label="Получение статуса сервера" className="h-24 w-full"/>:!supported?<Note tone="warn">На сервере ещё не настроено хранилище или ключ издателя для подписанных обновлений. Удалённые операции недоступны.</Note>:<>
  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
    <div className="min-w-0">
      <p className="font-semibold">Релизы</p>
      <p className="text-xs text-muted">{release?'Выбран ClubShell '+release.version+' · '+releaseLabels[release.status]:'Нет выбранного релиза'} · {state.items.filter(x=>x.status!=='retired').length} пак.</p>
    </div>
    <Button ref={releaseTrigger} variant="secondary" aria-haspopup="dialog" aria-expanded={releasesOpen} disabled={busy} onClick={()=>setReleasesOpen(true)}>Управление релизами</Button>
  </div>
  {releasesOpen&&<Sheet size="xl" title="Управление релизами" onClose={busy?undefined:()=>{setReleasesOpen(false);resetUploadFiles();setUploadMode('archive');requestAnimationFrame(()=>releaseTrigger.current?.focus());}}>
  <Section title="Загрузить подписанный релиз">
    <p className="text-sm text-muted">Выберите подписанный ZIP с manifest.json, manifest.sig и ClubShell.msi. Распаковка происходит в браузере. Сначала проверяем SHA-256 файла и каждого блока, затем сервер проверяет подпись. Загрузка не устанавливает обновление на ПК.</p>
    <p className="mt-2 text-xs text-muted">Лимит: {size(state.maxReleaseBytes)} на релиз, до {state.maxReleases} пакетов / {size(state.maxTotalBytes)} всего. Блоки по {size(state.chunkSize)}. Не загружайте приватный ключ издателя.</p>
    <form onSubmit={upload} className="mt-4 grid gap-3 lg:grid-cols-3">
      <div className="flex flex-wrap items-center justify-between gap-2 lg:col-span-3"><strong className="text-sm">{uploadMode==='archive'?'ZIP-архив':'Отдельные файлы'}</strong><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={()=>{resetUploadFiles();setUploadMode(uploadMode==='archive'?'files':'archive');setActionError('');}}>{uploadMode==='archive'?'Загрузить три файла вручную':'Загрузить ZIP-архив'}</Button></div>
      {uploadMode==='archive'?<label className="flex flex-col gap-2 text-sm text-muted lg:col-span-3">Архив обновления ZIP<input ref={archiveInput} aria-label="Архив обновления ZIP" type="file" className="w-full min-w-0 rounded-lg border border-input p-3 file:me-2 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-2 file:text-secondary-foreground" accept=".zip,application/zip,application/x-zip-compressed" disabled={busy} onChange={e=>setArchiveFile(e.target.files?.[0]??null)}/>{archiveFile&&<span className="text-xs text-muted">{archiveFile.name} · {size(archiveFile.size)}</span>}</label>:<>
      <label className="flex flex-col gap-2 text-sm text-muted">Манифест JSON<input ref={manifestInput} aria-label="Подписанный манифест JSON" type="file" className="w-full min-w-0 rounded-lg border border-input p-2 file:me-2 file:rounded-md file:border-0 file:bg-secondary file:px-2 file:py-1 file:text-secondary-foreground" accept=".json,application/json" disabled={busy} onChange={e=>setManifestFile(e.target.files?.[0]??null)}/></label>
      <label className="flex flex-col gap-2 text-sm text-muted">Подпись manifest.sig<input ref={sigInput} aria-label="Файл подписи манифеста" type="file" className="w-full min-w-0 rounded-lg border border-input p-2 file:me-2 file:rounded-md file:border-0 file:bg-secondary file:px-2 file:py-1 file:text-secondary-foreground" accept=".sig,.txt,text/plain" disabled={busy} onChange={e=>setSigFile(e.target.files?.[0]??null)}/></label>
      <label className="flex flex-col gap-2 text-sm text-muted">Пакет ClubShell.msi<input ref={msiInput} aria-label="Файл MSI" type="file" className="w-full min-w-0 rounded-lg border border-input p-2 file:me-2 file:rounded-md file:border-0 file:bg-secondary file:px-2 file:py-1 file:text-secondary-foreground" accept=".msi,application/x-msi" disabled={busy} onChange={e=>setMsiFile(e.target.files?.[0]??null)}/></label>
      </>}
      <div className="flex flex-wrap gap-2 lg:col-span-3"><Button type="submit" disabled={busy||!!listError||(uploadMode==='archive'?!archiveFile:!manifestFile||!sigFile||!msiFile)}>Проверить и загрузить</Button>
       {uploading&&<Button type="button" variant="secondary" onClick={stopUpload}>Прервать загрузку</Button>}
      </div>
      {progress&&<div role="status" className="lg:col-span-3"><Progress aria-label="Ход загрузки релиза" value={progress.done} max={progress.total}><ProgressLabel>{progress.label}</ProgressLabel><ProgressValue/></Progress></div>}
    </form>
    {uploading&&<p className="mt-2 text-xs text-muted">Если уйдёте с этой страницы, дальнейшая загрузка остановится; черновик можно продолжить теми же файлами.</p>}
  </Section>
  <Section title="Релизы">
   <Table rows={state.items} rowKey={x=>x.id} selectedKey={release?.id??''} onRowClick={x=>{if(!busy)choose(x.id);}} empty="Релизов ещё нет" columns={[
    {key:'version',title:'Версия',render:x=><strong className="text-hi">{x.version}</strong>},
    {key:'size',title:'Размер',render:x=>size(x.size)},
    {key:'status',title:'Статус',render:x=><Badge tone={x.status==='ready'?'live':x.status==='draft'?'warn':'muted'}>{releaseLabels[x.status]}</Badge>},
    {key:'blocks',title:'Блоки',render:x=>x.uploadedChunks.length+'/'+x.chunkCount},
    {key:'expires',title:'Действует до',render:x=>formatLogTime(x.expiresAt)},
    {key:'action',title:'Действия',render:x=><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" disabled={busy} onClick={()=>choose(x.id)}>Выбрать</Button>{['draft','ready','deleting'].includes(x.status)&&<Button size="sm" variant="danger" disabled={busy||!!listError||x.targets.some(t=>activeRemoteTarget(t.state))} title={x.targets.some(t=>activeRemoteTarget(t.state))?'Есть активные задания на ПК':undefined} onClick={()=>void remove(x)}>{x.status==='deleting'?'Повторить удаление':'Удалить пакет'}</Button>}</div>},
   ]}/>
   {release&&<div className="mt-3 rounded-lg border border-accent/10 p-3 text-sm"><strong className="text-hi">ClubShell {release.version}</strong><p className="mt-1 text-muted whitespace-pre-wrap">{release.releaseNotes}</p><p className="mt-2 break-all font-mono text-xs text-muted">SHA-256: {release.sha256}</p>{!releaseActive&&release.status==='ready'&&<p className="mt-2 text-warning">Срок действия релиза истёк. Новые операции подготовки и установки недоступны.</p>}</div>}
  </Section>
  {actionError&&<Note tone="err">{actionError}</Note>}{notice&&<Note tone="ok">{notice}</Note>}
  </Sheet>}
  </>}
  <Section title="Игровые компьютеры">
    <p className="mb-3 text-sm text-muted">Подготовка доступна только для подписанного релиза новее Agent и Shell. Пакеты второго издателя (1.0.50+) требуют доверенного перехода на 1.0.49. Игрок сам подтверждает или откладывает скачивание и установку. В 1.0.50 и новее команда «Установить сейчас» открывает локальное подтверждение Windows без ожидания выхода из игры.</p>
    {supported&&state.canApply!==true&&<Note tone="warn">Автоматическая установка с сервера отключена. Подписанное обновление скачивается и проверяется на игровом ПК, установка запускается после локального подтверждения администратора Windows. Сервер очищает устаревшие пакеты, сохраняя действующие релизы и активные задания.</Note>}<Table rows={rows} rowKey={x=>x.id} empty="Нет подключённых игровых ПК" columns={[
     {key:'select',title:'Выбор',render:r=><input type="checkbox" aria-label={'Выбрать EZ'+r.number+' для подготовки'} checked={checked.includes(r.id)&&stageEligible(r)} disabled={busy||!!listError||!stageEligible(r)} onChange={e=>setChecked(old=>e.target.checked?[...old,r.id]:old.filter(id=>id!==r.id))}/>},
     {key:'pc',title:'ПК',render:r=><div><strong className="text-hi">EZ{r.number}</strong><p className="text-xs text-muted">{r.pc?.status==='offline'||!r.pc?'Не в сети':r.pc.status==='busy'?'Игровая сессия':'Подключён'}</p></div>},
     {key:'versions',title:'Текущие версии',render:r=><div><p>Agent {r.pc?.agentVersion??r.target?.installedAgentVersion??'—'}</p><p className="text-xs text-muted">Shell {r.pc?.shellVersion??r.target?.installedShellVersion??'—'}</p></div>},
     {key:'status',title:'Обновление',render:r=>reportedRemoteInstall(r.pc,r.target,release?.version)?<div><Badge tone="live">Версия подтверждена ПК</Badge><p className="mt-1 text-xs text-muted">Ожидается сверка серверного задания</p></div>:r.target?<div><Badge tone={targetTones[r.target.state]}>{targetLabels[r.target.state]}</Badge>{r.target.applyAuthorized&&['staged','waiting'].includes(r.target.state)&&<p className="mt-1 text-xs text-muted">Установка разрешена</p>}{r.target.errorCode&&r.target.state==='failed'&&<p className="mt-1 text-xs text-danger-ink">{r.target.errorCode==='installerUnavailable'?'Проверенный установщик недоступен; удалённая установка не выполнена.':/^[\w.:-]{1,80}$/.test(r.target.errorCode)?r.target.errorCode:'Ошибка обновления'}</p>}<p className="mt-1 text-xs text-muted">{formatLogTime(r.target.updatedAt)}</p></div>:(bootstrapRequired(r.pc?.agentVersion)||bootstrapRequired(r.pc?.shellVersion))?<Badge tone="warn">Локальная установка</Badge>:release&&compareRemoteVersions(r.pc?.agentVersion,release.version)!==null&&compareRemoteVersions(r.pc?.agentVersion,release.version)!>=0&&compareRemoteVersions(r.pc?.shellVersion,release.version)!==null&&compareRemoteVersions(r.pc?.shellVersion,release.version)!>=0?<Badge tone="live">Не требуется</Badge>:<span className="text-muted">—</span>},
     {key:'actions',title:'Действия',render:r=>r.target&&release&&state?.enabled&&!reportedRemoteInstall(r.pc,r.target,release.version)?<div className="flex flex-wrap gap-2">
      {releaseActive&&['staged','waiting'].includes(r.target.state)&&!r.target.applyAuthorized&&<Button size="sm" disabled={busy||!!listError||!canApplyRemote(state.canApply,r.target.state,r.target.applyAuthorized)} onClick={()=>void act('apply',[r.id])}>Разрешить установку</Button>}
      {canCancelRemote(r.target.state)&&<Button size="sm" variant="ghost" disabled={busy||!!listError} onClick={()=>void act('cancel',[r.id])}>Отменить</Button>}
     </div>:<span className="text-muted">—</span>},
    ]}/>
    {supported&&releaseActive&&<Button disabled={busy||!!listError||stageIds.length===0} onClick={()=>void act('targets',stageIds)}>Подготовить выбранные ПК ({stageIds.length})</Button>}
  </Section>
  {!releasesOpen&&<>{actionError&&<Note tone="err">{actionError}</Note>}{notice&&<Note tone="ok">{notice}</Note>}</>}
 </OwnerPage>;
}
