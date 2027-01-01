import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { PlusIcon, RefreshCwIcon } from 'lucide-react';
import { AdminError, updatePlansApi, type UpdatePlan, type UpdatePlanDraft, type UpdatePlanStatus, type UpdatePlanAssignee } from '@/api';
import { useToast } from '@/ezhub/toast';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { formatLogTime, newestFirst } from '@/logDates';

const assignees:UpdatePlanAssignee[]=['anton','alfred'];
const assigneeLabels:Record<UpdatePlanAssignee,string>={anton:'Антон',alfred:'Alfred'};
const statuses:UpdatePlanStatus[]=['planned','inProgress','completed','rejected','postponed'];
const labels:Record<UpdatePlanStatus,string>={planned:'В планах',inProgress:'В работе',completed:'Выполнено',rejected:'Отклонено',postponed:'Отложено'};
const tones:Record<UpdatePlanStatus,string>={
 planned:'border-primary/30 text-primary',inProgress:'border-warning/30 text-warning',
 completed:'border-success/30 text-success',rejected:'border-destructive/30 text-destructive',postponed:'border-border text-muted-foreground',
};
type Draft=UpdatePlanDraft & {id?:string;revision?:number;createdAt?:string;updatedAt?:string};
const blank=():Draft=>({title:'',description:'',status:'planned'});
const fieldClass='min-w-0 w-full rounded-lg border border-input bg-card px-3 py-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
function errorText(e:unknown,editing=false):string{
 const code=e instanceof AdminError?e.status:0;
 if(code===409)return editing?'План изменили в другой сессии. Ваш текст сохранён в форме: закройте её и откройте актуальный план перед повторной правкой.':'Достигнут лимит планов. Обновите список.';
 if(code===403||code===401)return 'Раздел доступен только администратору.';
 if(code===400||code===413)return 'Проверьте название, описание и статус плана.';
 return 'Не удалось связаться с сервером. Обновите список перед повторной попыткой.';
}

export function UpdatePlansPage():JSX.Element {
 const toast=useToast();
 const [items,setItems]=useState<UpdatePlan[]|null>(null),[limit,setLimit]=useState(1000);
 const [filter,setFilter]=useState<UpdatePlanStatus|'all'>('all'),[assigneeFilter,setAssigneeFilter]=useState<UpdatePlanAssignee|'all'>('all'),[query,setQuery]=useState('');
 const [draft,setDraft]=useState<Draft|null>(null),[busy,setBusy]=useState(false),[refreshing,setRefreshing]=useState(false);
 const [listError,setListError]=useState(''),[saveError,setSaveError]=useState(''),[statusError,setStatusError]=useState('');
 const mounted=useRef(false),serial=useRef(0),loading=useRef<number|null>(null),saving=useRef(false);
 const load=useCallback(async()=>{
  if(!mounted.current||loading.current!==null||saving.current)return;
  const request=++serial.current;loading.current=request;setRefreshing(true);
  try{
   const result=await updatePlansApi.list();
   if(mounted.current&&request===serial.current){setItems(result.items);setLimit(result.limit);setListError('');}
  }catch(e){
   if(mounted.current&&request===serial.current)setListError(errorText(e));
  }finally{
   if(loading.current===request){loading.current=null;if(mounted.current)setRefreshing(false);}
  }
 },[]);
 useEffect(()=>{
  mounted.current=true;void load();
  const timer=window.setInterval(()=>{if(!document.hidden)void load();},30000);
  const visible=()=>{if(!document.hidden)void load();};
  document.addEventListener('visibilitychange',visible);
  return()=>{mounted.current=false;serial.current++;loading.current=null;window.clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
 },[load]);
 const counts=useMemo(()=>Object.fromEntries(statuses.map(status=>[status,items?.filter(p=>p.status===status).length??0])),[items]);
 const activeCounts=useMemo(()=>Object.fromEntries(assignees.map(assignee=>[assignee,items?.filter(p=>p.assignee===assignee&&(p.status==='planned'||p.status==='inProgress')).length??0])),[items]);
 const search=query.trim().toLocaleLowerCase('ru');
 const filtered=items?.filter(p=>(filter==='all'||p.status===filter)&&(assigneeFilter==='all'||p.assignee===assigneeFilter)&&(!search||[p.title,p.description].join(' ').toLocaleLowerCase('ru').includes(search)));
 function begin(plan?:UpdatePlan){
  if(saving.current||draft)return;
  setSaveError('');setStatusError('');
  setDraft(plan?{id:plan.id,revision:plan.revision,title:plan.title,description:plan.description,status:plan.status,assignee:plan.assignee,createdAt:plan.createdAt,updatedAt:plan.updatedAt}:blank());
 }
 async function save(event:FormEvent){
  event.preventDefault();
  if(!draft||saving.current||!draft.title.trim())return;
  const data={title:draft.title.trim(),description:draft.description.trim(),status:draft.status,...(draft.assignee?{assignee:draft.assignee}:{})};
  saving.current=true;serial.current++;loading.current=null;setRefreshing(false);setBusy(true);setSaveError('');
  try{
   const result=draft.id?await updatePlansApi.edit(draft.id,{...data,revision:draft.revision!}):await updatePlansApi.create(data);
   if(!mounted.current)return;
   setItems(old=>newestFirst([result.item,...(old??[]).filter(p=>p.id!==result.item.id)],p=>p.updatedAt));
   setDraft(null);toast(draft.id?'План обновлён':'План добавлен','success');
  }catch(e){
   if(mounted.current){setSaveError(errorText(e,!!draft.id));toast('Не удалось сохранить план','error');}
  }finally{
   saving.current=false;if(mounted.current){setBusy(false);void load();}
  }
 }
 async function changePlan(plan:UpdatePlan,status:UpdatePlanStatus,assignee:UpdatePlanAssignee|null,field:'status'|'assignee'){
  if(saving.current||draft||listError||(status===plan.status&&assignee===plan.assignee)||!statuses.includes(status)||(assignee!==null&&!assignees.includes(assignee)))return;
  saving.current=true;serial.current++;loading.current=null;setRefreshing(false);setBusy(true);setStatusError('');
  try{
   // Preserve the complete current plan and exact revision; change only the selected field.
   const result=await updatePlansApi.edit(plan.id,{title:plan.title,description:plan.description,status,assignee,revision:plan.revision});
   if(!mounted.current)return;
   setItems(old=>newestFirst([result.item,...(old??[]).filter(p=>p.id!==result.item.id)],p=>p.updatedAt));
   toast(field==='status'?'Статус обновлён':'Исполнитель обновлён','success');
  }catch(e){
   if(mounted.current){
    setStatusError(e instanceof AdminError&&e.status===409
      ?'План изменили в другой сессии. Список обновится; выберите значение ещё раз.'
      :'Не удалось подтвердить изменение. Список обновится; проверьте значение перед повторной попыткой.');
    toast(field==='status'?'Не удалось изменить статус':'Не удалось изменить исполнителя','error');
   }
  }finally{
   saving.current=false;if(mounted.current){setBusy(false);void load();}
  }
 }
 return <section className="grid min-w-0 gap-4">
   <header className="flex flex-wrap items-start justify-between gap-3">
    <div>
     <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Будущие обновления</h1>
     <p className="mt-1 text-sm text-muted-foreground">Дорожная карта EZHUB. Новые задачи автоматически распределяются между разработчиками с учётом активной нагрузки.</p>
    </div>
    <div className="flex flex-wrap gap-2">
     <Button type="button" variant="outline" disabled={refreshing||busy} onClick={()=>void load()}><RefreshCwIcon aria-hidden="true"/> Обновить список</Button>
     <Button type="button" disabled={busy||!!draft||!items||!!listError||items.length>=limit} onClick={()=>begin()}><PlusIcon aria-hidden="true"/> Добавить план</Button>
    </div>
   </header>
   <Card className="gap-3">
    <CardHeader><h2 className="font-semibold">Статусы планов</h2><p className="text-xs text-muted-foreground">Выберите статус для фильтрации.</p></CardHeader>
    <CardContent className="flex flex-wrap gap-2" role="group" aria-label="Статусы планов">
     <Button type="button" variant={filter==='all'?'default':'outline'} aria-pressed={filter==='all'} onClick={()=>setFilter('all')}>Все <span className="tabular-nums">{items?.length??'—'}</span></Button>
     {statuses.map(status=><Button type="button" key={status} variant={filter===status?'default':'outline'} aria-pressed={filter===status} onClick={()=>setFilter(status)}>
      {labels[status]} <span className="tabular-nums">{items?counts[status]:'—'}</span>
     </Button>)}
    </CardContent>
    <CardContent className="flex flex-wrap gap-2" role="group" aria-label="Исполнители">
     <Button type="button" variant={assigneeFilter==='all'?'default':'outline'} aria-pressed={assigneeFilter==='all'} onClick={()=>setAssigneeFilter('all')}>Все исполнители</Button>
     {assignees.map(assignee=><Button type="button" key={assignee} variant={assigneeFilter===assignee?'default':'outline'} aria-pressed={assigneeFilter===assignee} onClick={()=>setAssigneeFilter(assignee)}>{assigneeLabels[assignee]} <span className="tabular-nums">{items?activeCounts[assignee]:'—'}</span></Button>)}
     <span className="self-center text-xs text-muted-foreground">В планах + в работе</span>
    </CardContent>
   </Card>
   {draft&&<Sheet open onOpenChange={open=>{if(!open&&!saving.current){setDraft(null);setSaveError('');}}}>
    <SheetContent className="max-h-[100svh] w-full overflow-y-auto overscroll-contain p-4 sm:max-w-lg sm:p-6" showCloseButton={!busy}>
     <SheetHeader className="p-0 pr-9">
      <SheetTitle className="text-xl font-semibold">{draft.id?'Редактирование плана':'Новый план'}</SheetTitle>
      <SheetDescription>{draft.id?'Название, описание, статус и исполнитель плана.':'Добавьте идею для будущего обновления.'}</SheetDescription>
     </SheetHeader>
     {draft.id&&<div className="grid gap-1 text-xs tabular-nums text-muted-foreground">
      <span>Создан: <time dateTime={draft.createdAt}>{formatLogTime(draft.createdAt)}</time></span>
      <span>Изменён: <time dateTime={draft.updatedAt}>{formatLogTime(draft.updatedAt)}</time></span>
     </div>}
     <form onSubmit={save} className="grid gap-4">
      <label className="grid gap-1.5 text-sm">Название плана<Input aria-label="Название плана" required maxLength={160} disabled={busy} value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value})}/></label>
      <label className="grid gap-1.5 text-sm">Описание<textarea aria-label="Описание" rows={5} maxLength={4000} className={fieldClass+' resize-y'} disabled={busy} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/><span className="text-xs text-muted-foreground">{draft.description.length} / 4000</span></label>
      <label className="grid max-w-xs gap-1.5 text-sm">Статус плана<select aria-label="Статус плана" className={fieldClass} disabled={busy} value={draft.status} onChange={e=>setDraft({...draft,status:e.target.value as UpdatePlanStatus})}>{statuses.map(status=><option key={status} value={status}>{labels[status]}</option>)}</select></label>
      <label className="grid max-w-xs gap-1.5 text-sm">Исполнитель<select aria-label="Исполнитель плана" className={fieldClass} disabled={busy} value={draft.assignee??''} onChange={e=>setDraft({...draft,assignee:e.target.value?e.target.value as UpdatePlanAssignee:null})}><option value="" disabled={!!draft.id}>{draft.id?'Не назначен':'Автоматически (меньше активных задач)'}</option>{assignees.map(assignee=><option key={assignee} value={assignee}>{assigneeLabels[assignee]}</option>)}</select></label>
      {saveError&&<p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-danger-ink">{saveError}</p>}
      <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy||!draft.title.trim()}>{busy?'Сохранение…':'Сохранить план'}</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{setDraft(null);setSaveError('');}}>Отмена</Button></div>
     </form>
    </SheetContent>
   </Sheet>}
   <Card className="min-w-0">
    <CardHeader className="flex flex-wrap items-start justify-between gap-2">
     <div><h2 className="text-base font-semibold">Планы разработки</h2><p className="text-xs text-muted-foreground">Нажмите на тему, чтобы открыть план. Последние изменения сверху.</p></div>
     {items&&<span className="text-xs text-muted-foreground">{items.length} / {limit}</span>}
    </CardHeader>
    <CardContent className="grid min-w-0 gap-3">
     <Input type="search" aria-label="Поиск планов" placeholder="Поиск по названию и описанию" value={query} onChange={e=>setQuery(e.target.value)}/>
     {statusError&&<p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-danger-ink">{statusError}</p>}
     {listError&&<p role="alert" className="rounded-lg border border-destructive/30 p-3 text-sm text-danger-ink">{listError} {items&&'Показаны последние полученные данные.'}</p>}
     {!filtered&&!listError&&<div role="status" aria-label="Загрузка планов" className="grid gap-2"><Skeleton className="h-24 w-full"/><Skeleton className="h-24 w-full"/></div>}
     {filtered?.length===0&&<p className="py-4 text-sm text-muted-foreground">{search?'Планы не найдены.':assigneeFilter!=='all'?'У этого исполнителя нет планов с выбранным статусом.':filter==='all'?'Планов пока нет. Добавьте первую идею.':'В этом статусе пока нет планов.'}</p>}
     {filtered?.map(plan=><article key={plan.id} className="flex min-w-0 flex-col items-stretch justify-between gap-3 sm:flex-row sm:items-center rounded-lg border border-border p-2 transition-colors hover:border-primary/30 sm:px-3">
      <h3 className="min-w-0 flex-1 font-semibold leading-snug">
       <button type="button" className="w-full break-words rounded-md px-1 py-1.5 text-left text-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50" disabled={busy||!!draft||!!listError} onClick={()=>begin(plan)}>{plan.title}</button>
      </h3>
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
      <select aria-label={'Статус '+plan.title} title="Изменить статус" className={'h-8 w-32 shrink-0 rounded-lg border bg-card px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:w-36 '+tones[plan.status]} disabled={busy||refreshing||!!draft||!!listError} value={plan.status} onChange={event=>void changePlan(plan,event.target.value as UpdatePlanStatus,plan.assignee??null,'status')}>
       {statuses.map(status=><option key={status} value={status} className="bg-card text-foreground">{labels[status]}</option>)}
      </select>
      <select aria-label={'Исполнитель '+plan.title} title="Назначить исполнителя" className="h-8 w-32 shrink-0 rounded-lg border border-border bg-card px-2 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:w-36" disabled={busy||refreshing||!!draft||!!listError} value={plan.assignee??''} onChange={event=>void changePlan(plan,plan.status,event.target.value as UpdatePlanAssignee,'assignee')}>
       <option value="" disabled>Не назначен</option>
       {assignees.map(assignee=><option key={assignee} value={assignee}>{assigneeLabels[assignee]}</option>)}
      </select>
      </div>
     </article>)}

    </CardContent>
   </Card>
  </section>;
}
