import { lazy, Suspense } from 'react';
import { ListTodoIcon, MessageSquareIcon } from 'lucide-react';
import { DashboardMetrics, EventJournal, UpdatesSummary } from '@/ezhub/Overview';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { EzHubUi, useEzHubTheme } from '@/ezhub/theme';
import { ToastProvider, useToast } from '@/ezhub/toast';
import { Skeleton } from '@/components/ui/skeleton';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { adminApi, clubApi, hasToken, mediaUrl, privateAccountsApi, privateAdminApi, setToken, type ClubSettings, type HallPc, type Overview, type PrivateAccount, type PrivateAdminIdentity, type PrivateEvent, type OnePcCommandKind } from '@/api';
import { setCalls, useCalls, ackCall, resolveCall } from '@/calls';
import { onShowPc, signedOut } from '@/desk';
import { describe } from '@/errors';
import { formatLogTime, newestFirst } from '@/logDates';
import { MapIcon, MonitorIcon, BellIcon, DownloadIcon, UsersIcon, ClockIcon, GamepadIcon, BrushIcon, ChartIcon, ShieldIcon, ScreenIcon } from '@/icons';
import { Button, Input, Panel, Chip } from '@/ui';
import { PrivateConsoleFrame, type PrivateGroup } from '@/PrivateConsoleFrame';
import { PrivateLogin } from '@/PrivateLogin';


import { PcDownloadPolicyPanel } from '@/PcDownloadPolicyPanel';






import { PolicyEditor } from '@/pages/policyEditor';
import { SETTINGS_SAVED } from '@/settings';
import { OwnerPage } from '@/pages/ownerKit';
import { PageHeader } from '@/ui';
import {ClubPcDiagnostics} from '@/ClubPcDiagnostics';
import { SupportChatPanel, useSupportChatInbox } from '@/SupportChatPanel';

const HomeStatsPage = lazy(() => import('@/HomeStatsPage').then(module => ({ default: module.HomeStatsPage })));
const RemoteUpdatesPage = lazy(() => import('@/RemoteUpdatesPage').then(module => ({ default: module.RemoteUpdatesPage })));
const UpdatePlansPage = lazy(() => import('@/UpdatePlansPage').then(module => ({ default: module.UpdatePlansPage })));
const PrivateAccountsPanel = lazy(() => import('@/PrivateAccountsPanel').then(module => ({ default: module.PrivateAccountsPanel })));
const EnrollmentKeysPanel = lazy(() => import('@/EnrollmentKeysPanel').then(module => ({ default: module.EnrollmentKeysPanel })));
const HomeCatalogPage = lazy(() => import('@/HomeCatalogPage').then(module => ({ default: module.HomeCatalogPage })));
const DesktopExitPinPanel = lazy(() => import('@/DesktopExitPinPanel').then(module => ({ default: module.DesktopExitPinPanel })));
const PrivateSettings = lazy(() => import('@/PrivateSettings').then(module => ({ default: module.PrivateSettings })));
const InterfacePage = lazy(() => import('@/pages/InterfacePage'));

const seats = [1, 2, 3, 4, 5] as const;
type Tab = 'overview'|'computers'|'calls'|'supportchat'|'users'|'events'|'settings'|'customization'|'catalog'|'permissions'|'stats'|'enrollment'|'updates'|'roadmap';
const routeFor:Record<Tab,string>={overview:'map',computers:'hall',calls:'calls',supportchat:'support-chat',users:'clients',events:'events',settings:'settings',customization:'interface',catalog:'catalog',stats:'reports',permissions:'control',enrollment:'enrollment',updates:'updates',roadmap:'roadmap'};
function readTab():Tab {
  const hash=window.location.hash.replace(/^#\/?/,'').split('/')[0];
  return (Object.keys(routeFor) as Tab[]).find(id=>routeFor[id]===hash||id===hash)??'overview';
}
const statusLabels: Record<HallPc['status'], string> = {free:'Свободен',busy:'В игре',locked:'Заблокирован',maintenance:'Обслуживание',booked:'Зарезервирован',offline:'Не в сети'};
const eventLabels:Record<string,string>={sessionOpen:'Вход в аккаунт',sessionEnd:'Выход из аккаунта',adminCall:'Вызов администратора',adminCallAck:'Вызов принят',adminCallResolved:'Вызов закрыт',pcCommand:'Команда ПК',pcAdd:'Добавление ПК',pcUpdate:'Настройки ПК',pcMaintenanceEnabled:'Режим обслуживания включён',pcMaintenanceDisabled:'Режим обслуживания выключен',pcDelete:'Удаление ПК',pcMerge:'Объединение ПК',clientPassword:'Изменение пароля',accountRights:'Изменение прав аккаунта',accountCreated:'Создание аккаунта',pcDownloadsAllowed:'Скачивания разрешены на ПК',pcDownloadsBlocked:'Скачивания запрещены на ПК',policySave:'Изменение ограничений',policyReset:'Сброс ограничений','download:pending':'Запрос скачивания','download:approved':'Скачивание разрешено','download:denied':'Скачивание отклонено','download:consumed':'Разрешение использовано','download:cancelled':'Скачивание отменено','download:expired':'Запрос истёк','download:downloadCompleted':'Файл скачан','download:downloadFailed':'Ошибка скачивания','download:downloadCancelled':'Передача отменена',privateAdminLogin:'Вход администратора в панель',privateAdminLogout:'Выход администратора из панели',accountDeleted:'Удаление аккаунта',accountUpdated:'Изменение аккаунта',accountRoleChanged:'Изменение роли',pcEnrollmentIssued:'Ключ подключения выдан',pcEnrollmentRevoked:'Ключ подключения отозван',pcEnrollmentDiscarded:'Незавершённая регистрация удалена',updateReleaseCreated:'Черновик релиза создан',updateReleaseReady:'Релиз проверен',updateReleaseRetired:'Релиз удалён',updateReleaseAutoRetired:'Устаревший пакет удалён автоматически',updateStagedTarget:'Запрошена подготовка ПК',updateApplyAuthorized:'Установка разрешена',updateCanceled:'Обновление отменено'};
const accountLabel=(u:Overview['seats'][number]['user']|undefined)=>u?((u.username??u.displayName)+(u.username&&u.displayName!==u.username?' · '+u.displayName:'')+(u.role==='admin'?' · Администратор':' · Игрок')):'Нет активного аккаунта';
const time=formatLogTime;

function CallsPanel({onDevice}:{onDevice:(id:string)=>void}): JSX.Element {
  const toast=useToast();const calls=useCalls();const [busy,setBusy]=useState<string|null>(null);const [error,setError]=useState('');
  return <Panel edge className="rounded-xl p-5"><h2 className="mb-4 font-display text-lg text-hi">Вызовы администратора</h2>
    {calls===null?<p className="text-muted">Получение вызовов…</p>:calls.length===0?<p className="text-muted">Нет активных вызовов.</p>:calls.map(c=><div key={c.id} className="flex flex-wrap items-center gap-3 border-b border-accent/10 py-3 last:border-0"><div className="min-w-[170px] flex-1"><p className="font-display text-hi">{c.pcName} · {c.user?.displayName??'Без аккаунта'}</p><p className="text-xs text-muted">{time(c.at)} · {c.status==='open'?'Ожидает':c.status==='acked'?'Принят':'Закрыт'}</p>{c.message&&<p className="text-sm break-words">{c.message}</p>}</div>
      <Button variant="ghost" onClick={()=>onDevice(c.pcId)}>Компьютер</Button>
      {c.status==='open'&&<Button variant="secondary" disabled={busy!==null} onClick={async()=>{setBusy(c.id);setError('');try{const notified=await ackCall(c);toast(notified===false?'Вызов принят, ПК не уведомлён':'Вызов принят',notified===false?'warning':'success',c.pcName);}catch(e){setError(describe(e));toast('Не удалось принять вызов','error');}finally{setBusy(null);}}}>Иду</Button>}
      {c.status!=='resolved'&&<Button variant="ghost" disabled={busy!==null} onClick={async()=>{setBusy(c.id);setError('');try{await resolveCall(c);toast('Вызов закрыт','success',c.pcName);}catch(e){setError(describe(e));toast('Не удалось закрыть вызов','error');}finally{setBusy(null);}}}>Закрыть вызов</Button>}
    </div>)}
    {error&&<p role="alert" className="text-danger-ink text-sm">{error}</p>}
  </Panel>;
}

export function PrivateDesk(): JSX.Element {
  const theme = useEzHubTheme();
  return <EzHubUi.Provider value={true}><ToastProvider><PrivateDeskContent theme={theme}/></ToastProvider></EzHubUi.Provider>;
}

function PrivateDeskContent({ theme }: { theme: ReturnType<typeof useEzHubTheme> }): JSX.Element {
  const [staff,setStaff]=useState<PrivateAdminIdentity|null>(null);
  const [checking,setChecking]=useState(hasToken());
  const [pcs,setPcs]=useState<HallPc[]>([]);
  const [overview,setOverview]=useState<Overview|null>(null);
  const [accounts,setAccounts]=useState<PrivateAccount[]|null>(null);
  const [manageAccounts,setManageAccounts]=useState(false);
  const [allowFlexibleAccounts,setAllowFlexibleAccounts]=useState(false),[cashiersEnabled,setCashiersEnabled]=useState(false),[usageEnabled,setUsageEnabled]=useState(false);
  const production=location.protocol==='https:';
  const [events,setEvents]=useState<PrivateEvent[]|null>(null);
  const [logo,setLogo]=useState<string|null>(null);
  const [club,setClub]=useState('ClubShell');
  const [homeCustomization,setHomeCustomization]=useState<boolean|null>(null);
  const [settingsError,setSettingsError]=useState('');
  const settingsReady=useRef(false),settingsBusy=useRef(false);
  const [tab,setTabState]=useState<Tab>(readTab);
  const setTab=useCallback((next:Tab)=>{setTabState(next);const hash='#/'+routeFor[next];if(window.location.hash!==hash)window.location.hash=hash;},[]);
  useEffect(()=>{const changed=()=>setTabState(readTab());window.addEventListener('hashchange',changed);return()=>window.removeEventListener('hashchange',changed)},[]);
  const [selected,setSelected]=useState<string|null>(null);
  const [filter,setFilter]=useState<'all'|'free'|'busy'|'locked'|'maintenance'|'offline'|'unregistered'>('all');
  const [pending,setPending]=useState('');
  const [slot,setSlot]=useState<number>(1);
  const [error,setError]=useState('');
  const [eventsError,setEventsError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const refreshBusy=useRef(false), eventsBusy=useRef(false), generation=useRef(0);
  const calls=useCalls();const toast=useToast();
  const seenCalls=useRef<Set<string>|null>(null);
  useEffect(()=>{
    if(!staff){seenCalls.current=null;return;}
    if(calls===null)return;
    const open=new Set(calls.filter(c=>c.status==='open').map(c=>c.id));
    if(seenCalls.current)for(const c of calls){if(c.status==='open'&&!seenCalls.current.has(c.id))toast('Новый вызов администратора','warning',c.pcName);}
    seenCalls.current=open;
  },[staff,calls,toast]);

  useEffect(()=>{
    if(hasToken())void privateAdminApi.me().then(r=>{if(['admin','cashier'].includes(r.staff.role)&&r.staff.active)setStaff(r.staff);else setToken(null);}).catch(()=>setToken(null)).finally(()=>setChecking(false));
    const out=()=>{generation.current++;setStaff(null);};
    window.addEventListener('admin:signed-out',out);
    return()=>window.removeEventListener('admin:signed-out',out);
  },[]);
  const selectPc=useCallback((id:string)=>{setSelected(id);setTab('computers');},[setTab]);
  useEffect(()=>onShowPc(selectPc),[selectPc]);
  const refreshAccounts=useCallback(async()=>{const g=generation.current;const r=await privateAccountsApi.list();if(g===generation.current){setAccounts(r.items);setManageAccounts(r.manageable===true);setAllowFlexibleAccounts(r.allowFlexibleAccounts===true);setCashiersEnabled(r.cashiersEnabled===true);}},[]);
  const refresh=useCallback(async()=>{
    if(refreshBusy.current)return;refreshBusy.current=true;const g=generation.current;
    try{const [devices,info]=await Promise.all([clubApi.pcs(),adminApi.overview()]);if(g===generation.current){setPcs(devices.items);setOverview(info);setCalls(info.calls);setError('');}}
    catch(err){if(g===generation.current)setError(describe(err));}finally{refreshBusy.current=false;}
  },[]);
  const refreshEvents=useCallback(async()=>{if(eventsBusy.current)return;eventsBusy.current=true;const g=generation.current;try{const r=await privateAdminApi.events();if(g===generation.current){setEvents(newestFirst(r.items,e=>e.at));setEventsError('');}}catch(err){if(g===generation.current)setEventsError(describe(err));}finally{eventsBusy.current=false;}},[]);
  const branding=useCallback((s:ClubSettings)=>{setClub(s.branding.clubName);setLogo(mediaUrl(s.branding.logoUrl));setHomeCustomization(s.homeCustomization===true);setUsageEnabled(s.usageEnabled??s.homeCustomization===true);setSettingsError('');settingsReady.current=true;},[]);
  const refreshBranding=useCallback(async()=>{
    if(settingsBusy.current)return;
    settingsBusy.current=true;
    const g=generation.current;
    try{const s=await clubApi.settings();if(g===generation.current)branding(s);}
    catch(err){if(g===generation.current){settingsReady.current=false;setSettingsError(describe(err));}}
    finally{settingsBusy.current=false;}
  },[branding]);
  useEffect(()=>{
    if(!staff){setCalls(null);signedOut();setAccounts(null);setManageAccounts(false);setAllowFlexibleAccounts(false);setCashiersEnabled(false);setPcs([]);setOverview(null);setEvents(null);setSelected(null);setNotice('');setMessage('');setPending('');setError('');setEventsError('');settingsReady.current=false;setHomeCustomization(null);setSettingsError('');return;}
    void refresh();if(staff.role==='admin')void refreshAccounts().catch(err=>setNotice(describe(err)));
    void refreshBranding();
    const changed=()=>{void refreshBranding();};window.addEventListener(SETTINGS_SAVED,changed);
    const tick=setInterval(()=>{if(!document.hidden)void refresh();},production?20000:2000);
    const settingsTick=setInterval(()=>{if(!document.hidden&&!settingsReady.current)void refreshBranding();},4000);
    const visible=()=>{if(!document.hidden){void refresh();}};
    document.addEventListener('visibilitychange',visible);
    return()=>{generation.current++;clearInterval(tick);clearInterval(settingsTick);document.removeEventListener('visibilitychange',visible);window.removeEventListener(SETTINGS_SAVED,changed);};
  },[staff,refresh,refreshAccounts,refreshBranding,production]);
  useEffect(()=>{if(staff&&(tab==='events'||tab==='overview')){void refreshEvents();const id=setInterval(()=>{if(!document.hidden){void refreshEvents();}},production?20000:5000);return()=>clearInterval(id);}},[staff,tab,refreshEvents,production]);
  const assigned=(n:number)=>pcs.find(p=>p.approved!==false&&p.number===n);
  const candidates=pcs.filter(p=>p.approved===false);
  const available=seats.filter(n=>!assigned(n));
  const chosenSlot=available.includes(slot as 1|2|3|4|5)?slot:available[0];
  const selectedPc=pcs.find(p=>p.id===selected);
  const currentSeat=overview?.seats.find(s=>s.pc.id===selected);
  const callCount=calls?.filter(c=>c.status==='open').length??0;
  const supportChat=useSupportChatInbox(staff,tab==='supportchat');
  async function command(kind:OnePcCommandKind){
    if(!selectedPc||busy)return;
    if((kind==='reboot'||kind==='shutdown')&&!window.confirm(`${kind==='reboot'?'Перезагрузить':'Выключить'} ${selectedPc.name}?`))return;
    if(kind==='message'&&!message.trim())return;setBusy(true);setNotice('');
    try{const {ack}=await adminApi.command(selectedPc.id,{kind,...(kind==='message'?{text:message.trim()}: {})});setNotice(ack.ok?'Команда подтверждена ПК':`ПК не подтвердил команду: ${ack.error?.code??'unknown'}`);toast(ack.ok?'Команда доставлена':'Команда не подтверждена',ack.ok?'success':'warning',selectedPc.name);if(kind==='message')setMessage('');await refresh();}
    catch(err){setNotice(describe(err));toast('Не удалось отправить команду','error');}finally{setBusy(false);}
  }
  async function toggleMaintenance(){
    if(staff?.role!=='admin'||!selectedPc?.approved||busy||error||selectedPc.maintenanceEnabled===undefined)return;
    const pc=selectedPc,enabled=!pc.maintenanceEnabled;
    if(!window.confirm(enabled?'Включить обслуживание '+pc.name+'? Новые входы будут запрещены, текущая игровая сессия продолжится.':'Выключить обслуживание '+pc.name+' и разрешить новые входы?'))return;
    setBusy(true);setNotice('');
    try{await clubApi.setMaintenance(pc.id,enabled);setPcs(prev=>prev.map(p=>p.id===pc.id?{...p,maintenanceEnabled:enabled}:p));await refresh();toast(enabled?'Обслуживание включено':'Обслуживание завершено','success',pc.name);}
    catch(err){setNotice(describe(err));toast('Не удалось изменить обслуживание','error',pc.name);}
    finally{setBusy(false);}
  }
  async function removeOfflinePc(){
    if(staff?.role!=='admin'||!selectedPc||selectedPc.status!=='offline'||busy||!!error)return;
    if(!window.confirm('Удалить регистрацию '+selectedPc.name+'? Номер освободится, незавершённая сессия будет закрыта. Аккаунты игроков и история останутся. Для повторного подключения потребуется новый ключ.'))return;
    const pc=selectedPc;setBusy(true);setNotice('');
    try{await clubApi.deletePc(pc.id);setPcs(prev=>prev.filter(p=>p.id!==pc.id));setSelected(null);setNotice(pc.name+' удалён. Номер доступен для подключения.');toast('Устройство удалено','success',pc.name);await refresh();}
    catch(err){setNotice(describe(err));toast('Не удалось удалить устройство','error');}finally{setBusy(false);}
  }

  async function approve(e:FormEvent){e.preventDefault();if(busy||!candidates.some(p=>p.id===pending)||!chosenSlot)return;if(!window.confirm(`Подтвердить устройство как EZ${chosenSlot}?`))return;setBusy(true);setNotice('');try{await clubApi.updatePc(pending,{name:`EZ${chosenSlot}`,number:chosenSlot,maintenance:false});setPending('');toast('Компьютер подключён','success','EZ'+chosenSlot);await refresh();}catch(err){setNotice(describe(err));toast('Не удалось подключить компьютер','error');}finally{setBusy(false);}}
  if(checking)return <div role="status" aria-label="Проверка сессии" className="ez-login"><Skeleton className="h-64 w-full max-w-sm"/></div>;
  if(!staff)return <PrivateLogin onDone={setStaff} theme={theme}/>;
  const groups:PrivateGroup<Tab>[]=[
    {title:'Управление',items:[
      {id:'overview',title:'Обзор',icon:<MapIcon/>},
      {id:'calls',title:'Вызовы администратора',icon:<BellIcon/>,count:callCount},
      {id:'supportchat',title:'Чаты с гостями',icon:<MessageSquareIcon/>,count:supportChat.count},
      ...(staff.role==='admin'?[{id:'users' as const,title:'Настройки пользователей',icon:<UsersIcon/>}]:[]),
    ]},
    {title:'Настройка клуба',items:[
      {id:'computers',title:'Зал и устройства',icon:<MonitorIcon/>},
      ...(staff.role==='admin'?[{id:'enrollment' as const,title:'Ключи подключения',icon:<ShieldIcon/>},{id:'updates' as const,title:'Обновления',icon:<DownloadIcon/>},{id:'roadmap' as const,title:'Будущие обновления',icon:<ListTodoIcon/>}]:[]),
      ...(homeCustomization?[
        {id:'catalog' as const,title:'Игры',icon:<GamepadIcon/>},
        {id:'customization' as const,title:'Интерфейс и логотипы',icon:<BrushIcon/>},
        {id:'permissions' as const,title:'Разрешения',icon:<ShieldIcon/>}
      ]:homeCustomization===false?[{id:'settings' as const,title:'Настройки',icon:<ScreenIcon/>}]:[]),
    ]},
    {title:'Статистика',items:[
      ...(homeCustomization&&usageEnabled?[{id:'stats' as const,title:'Статистика',icon:<ChartIcon/>}]:[]),
      {id:'events',title:'Журнал событий',icon:<ClockIcon/>}
    ]}
  ];
  const visibleTab=groups.some(g=>g.items.some(i=>i.id===tab))?tab:'overview';
  const map=visibleTab==='overview'||visibleTab==='computers';
  const signOut=()=>{generation.current++;void privateAdminApi.logout().catch(()=>undefined);setToken(null);setStaff(null);window.dispatchEvent(new Event('admin:signed-out'));};
  return <PrivateConsoleFrame groups={groups} current={visibleTab} go={setTab} club={club} logo={logo} staffName={staff.name} staffRole={staff.role} theme={theme} connection={error ? "offline" : overview ? "online" : "loading"} signOut={signOut} supportChat={{count:supportChat.count,onOpen:()=>setTab('supportchat')}}>
    <div data-ez-content-grid className="flex min-h-0 min-w-0 flex-col gap-4">
      {(homeCustomization===null||settingsError)&&<div role={settingsError?'alert':'status'} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-accent/15 bg-bg/70 p-3 text-sm text-dim">
        <span>{settingsError?'Не удалось получить настройки клуба: '+settingsError:'Получение настроек клуба и доступных разделов…'}</span>
        {settingsError&&<Button variant="secondary" size="sm" onClick={()=>void refreshBranding()}>Повторить</Button>}
      </div>}
      {visibleTab==='overview'&&<>
        <div><h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Обзор клуба</h1><p className="mt-1 text-sm text-muted-foreground">Компьютеры, вызовы и события</p></div>
        <DashboardMetrics pcs={pcs} callCount={callCount} loading={!overview&&!error} unavailable={!overview&&!!error} />
      </>}
      {visibleTab==='computers'&&<h1 className="text-2xl font-semibold tracking-tight">Зал и устройства</h1>}
      {error&&<p role="alert" className="rounded-lg border border-danger/30 bg-bg/70 p-3 text-danger-ink">Нет актуальной связи с сервером: {error}</p>}
      {map&&<div className="grid min-w-0 grid-cols-1 gap-4">
        <Card className="flex min-w-0 flex-col gap-0 overflow-visible px-4 pb-4 pt-4 sm:px-5">
          <header className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-display text-lg text-hi">Игровые компьютеры</h2><Badge variant="outline">EZ1–EZ5</Badge></header>
          <div role="group" aria-label="Фильтр" className="-ml-3 mt-3 flex flex-wrap items-center gap-1">
            {([['all','Все'],['free','Свободные'],['busy','В игре'],['locked','Заблокированы'],['maintenance','Обслуживание'],['offline','Не в сети'],['unregistered','Без регистрации']] as const).map(([id,label])=><Chip key={id} pressed={filter===id} count={seats.filter(n=>id==='all'||(assigned(n)?.status??'unregistered')===id).length} onClick={()=>setFilter(id)}>{label}</Chip>)}
          </div>{!overview&&!error?<div role="status" aria-label="Загрузка компьютеров" data-ez-layout-grid="seats" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {seats.map(n=><Skeleton key={n} className="h-28 w-full rounded-md"/>)}
          </div>:<div data-ez-layout-grid="seats" className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {seats.filter(n=>filter==='all'||(assigned(n)?.status??'unregistered')===filter).map(n=>{const p=assigned(n),isSelected=!!p&&p.id===selected,activeCall=!!p&&calls?.some(c=>c.pcId===p.id&&c.status==='open'),status=p&&!error?p.status:'offline',label=p?(error?'Нет актуальных данных':statusLabels[p.status]):'Не подключён';return <button key={n} data-ez-motion-tile type="button" disabled={!p} onClick={()=>{if(p)setSelected(p.id)}} aria-pressed={isSelected} title={'EZ'+n+' · '+label}
              className={'focus-ring hud-focus group relative flex h-28 min-w-0 flex-col justify-between rounded-md border pb-[13px] pl-3.5 pr-3 pt-3 text-left transition-[border-color,box-shadow,opacity] duration-200 '+(isSelected?'border-accent/80 shadow-sel bg-accent/10':activeCall?'border-warning/[0.45] bg-warning/10':status==='offline'?'border-dashed border-accent/[0.12] bg-bg/30':'border-accent/[0.16] hover:border-accent/[0.26] bg-bg/50')+' disabled:opacity-75'}>
              <span aria-hidden="true" className={'pointer-events-none absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full '+(activeCall?'bg-warning':status==='busy'?'bg-accent':status==='free'?'bg-success':status==='offline'?'bg-text/20':'bg-danger')}/>
              <span className="relative flex items-center justify-between"><h3 className="font-display text-xl font-medium leading-none tracking-[-0.01em] text-text">EZ{n}</h3>{activeCall?<BellIcon className="text-warning" size={15}/>:<MonitorIcon size={16}/>}</span>
              <span className="relative flex min-w-0 flex-col gap-1"><span className="truncate text-xs font-medium text-text">{p&&status!=='offline'?accountLabel(overview?.seats.find(s=>s.pc.id===p.id)?.user):'Нет активного аккаунта'}</span><span className="truncate label-sm">{label}</span></span>
            </button>})}
          </div>}
        </Card>
      {selectedPc&&<Sheet open onOpenChange={open=>{if(!open)setSelected(null);}}>
      <SheetContent className="max-h-[100svh] w-full overflow-y-auto overscroll-contain p-4 sm:max-w-lg sm:p-6">
        <SheetHeader className="p-0 pr-9">
          <SheetTitle className="text-xl font-semibold">{selectedPc.name}</SheetTitle>
          <SheetDescription>{error ? 'Нет актуальных данных' : statusLabels[selectedPc.status]}</SheetDescription>
        </SheetHeader>
        <p className="my-3 text-sm text-muted">{selectedPc.status==='offline'||error?'Аккаунт не подтверждён':accountLabel(currentSeat?.user)}{selectedPc.kioskAlert?' · Требуется обслуживание':''}</p>
        <dl className="my-3 grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-muted">LAN IPv4</dt><dd>{selectedPc.network?.lanIpv4??'—'}</dd></div><div><dt className="text-muted">Tailscale IPv4</dt><dd>{selectedPc.network?.tailscaleIpv4??'Недоступен'}</dd></div><div><dt className="text-muted">Последний heartbeat</dt><dd>{time(selectedPc.lastHeartbeatAt)}</dd></div><div><dt className="text-muted">Версии</dt><dd>Agent {selectedPc.agentVersion??'—'} · Shell {selectedPc.shellVersion??'—'}</dd></div></dl>
        <details className="my-3 rounded-lg border border-accent/10 p-3"><summary className="cursor-pointer text-sm text-hi">Сетевые адаптеры</summary>{selectedPc.network?.adapters?.length?selectedPc.network.adapters.map((a,i)=><div key={a.name+i} className="mt-3 text-sm text-muted">{a.name} · {a.type} · {a.status} · {a.ipv4Addresses.join(', ')||'—'}</div>):<p className="mt-3 text-sm text-muted">Нет данных от агента этой версии.</p>}</details>
        <ClubPcDiagnostics pc={selectedPc} stale={!!error}/>
        {staff.role==='admin'&&selectedPc.approved&&<div className="my-3 rounded-lg border border-accent/10 p-3">
          <p className="font-semibold text-sm">Режим обслуживания</p>
          <p className="mt-1 mb-2 text-xs text-muted">Запрещает новые входы; не останавливает игры и не закрывает действующую сессию.</p>
          <Button variant="secondary" disabled={busy||!!error||selectedPc.maintenanceEnabled===undefined} onClick={()=>void toggleMaintenance()}>{selectedPc.maintenanceEnabled?'Завершить обслуживание':'Включить обслуживание'}</Button>
          {selectedPc.maintenanceEnabled===undefined&&<p className="mt-1 text-xs text-muted">Требуется сервер 1.1.</p>}
        </div>}
        {selectedPc.homeDownloadPolicy&&selectedPc.approved&&<PcDownloadPolicyPanel key={selectedPc.id} pcId={selectedPc.id}/>}
        <div className="flex flex-wrap gap-2">{(['lock','unlock','reboot','shutdown'] as const).map((kind,i)=><Button key={kind} variant={kind==='shutdown'?'danger':'secondary'} disabled={busy||!!error||selectedPc.status==='offline'} onClick={()=>void command(kind)}>{['Заблокировать','Разблокировать','Перезагрузить','Выключить'][i]}</Button>)}</div>
        <div className="mt-4 flex flex-wrap gap-2"><Input className="max-w-[30rem]" aria-label="Сообщение игроку" placeholder="Сообщение игроку" value={message} maxLength={500} onChange={e=>setMessage(e.target.value)}/><Button variant="secondary" disabled={busy||!!error||!message.trim()||selectedPc.status==='offline'} onClick={()=>void command('message')}>Отправить</Button></div>
        {notice&&<p role="status" className="rounded-lg border border-border p-3 text-sm">{notice}</p>}
        {staff.role==='admin'&&<div className="mt-5 border-t border-accent/10 pt-4"><Button variant="danger" disabled={busy||!!error||selectedPc.status!=='offline'} onClick={()=>void removeOfflinePc()}>Удалить устройство</Button><p className="mt-2 text-xs text-muted">Удаляется только регистрация отключённого ПК. Аккаунты и история сохраняются.</p></div>}

      </SheetContent></Sheet>}
      </div>}
      {map&&candidates.length>0&&<Panel className="rounded-xl p-5"><h2 className="mb-3 font-display text-lg text-hi">Подключение компьютера</h2><form onSubmit={approve} className="flex flex-wrap items-center gap-3"><select className="rounded-md border border-accent/20 bg-bg p-3 text-text" aria-label="Устройство" value={pending} onChange={e=>setPending(e.target.value)}><option value="">Выберите устройство</option>{candidates.map(p=><option key={p.id} value={p.id}>{p.name} · {p.macAddress??p.ipAddress}</option>)}</select><select className="rounded-md border border-accent/20 bg-bg p-3 text-text" aria-label="Номер компьютера" value={chosenSlot??''} onChange={e=>setSlot(Number(e.target.value))}>{available.map(n=><option key={n} value={n}>EZ{n}</option>)}</select><Button disabled={busy||!pending||!chosenSlot||!!error} type="submit">Подтвердить компьютер</Button></form></Panel>}
      {(visibleTab==='calls'||visibleTab==='overview')&&<CallsPanel onDevice={selectPc}/>}
      <Suspense fallback={<Skeleton role="status" aria-label="Загрузка раздела" className="h-44 w-full"/>}>
      {visibleTab==='supportchat'&&<SupportChatPanel key={staff.id} threads={supportChat.threads} error={supportChat.error} refresh={supportChat.refresh}/>}
      {visibleTab==='users'&&staff.role==='admin'&&<PrivateAccountsPanel accounts={accounts} canManage={manageAccounts} rootEditable={staff.name==='admin'} currentAdminUsername={staff.name} allowFlexibleAccounts={allowFlexibleAccounts} cashiersEnabled={cashiersEnabled} onSaved={refreshAccounts}/>}
      {(visibleTab==='overview'||visibleTab==='events')&&
        <EventJournal key={visibleTab} events={events} error={eventsError} labels={eventLabels} compact={visibleTab==='overview'}
          onOpen={visibleTab==='overview' ? ()=>setTab('events') : undefined} onReload={()=>void refreshEvents()} />}
      {visibleTab==='overview'&&staff.role==='admin'&&<UpdatesSummary onOpen={()=>setTab('updates')}/>}
      {visibleTab==='settings'&&<><PrivateSettings onBranding={branding}/>{staff.role==='admin'&&<DesktopExitPinPanel key={staff.id}/>}</>}
      {visibleTab==='customization'&&homeCustomization&&<InterfacePage privateMode/>}
      {visibleTab==='catalog'&&homeCustomization&&<HomeCatalogPage pcs={pcs} stale={!!error}/>}
      {visibleTab==='stats'&&homeCustomization&&<Suspense fallback={<Skeleton role="status" aria-label="Загрузка статистики" className="h-44 w-full"/>}><HomeStatsPage pcs={pcs}/></Suspense>}
      {visibleTab==='updates'&&staff.role==='admin'&&<RemoteUpdatesPage key={staff.id} pcs={pcs}/>}
      {visibleTab==='roadmap'&&staff.role==='admin'&&<UpdatePlansPage key={staff.id}/>}
      {visibleTab==='enrollment'&&staff.role==='admin'&&<EnrollmentKeysPanel key={staff.id} occupiedNumbers={pcs.filter(p=>p.approved===true).map(p=>p.number)}/>}
      {visibleTab==='permissions'&&homeCustomization&&<OwnerPage><PageHeader title='Разрешения' caption='Политика игровых ПК'/>{staff.role==='admin'&&<DesktopExitPinPanel key={staff.id}/>}<PrivateSettings onBranding={branding} policyOnly/><PolicyEditor privateMode/></OwnerPage>}
      </Suspense>
      {notice&&(!map||!selectedPc)&&<p role="status" className="rounded-lg bg-bg/70 p-3 text-sm text-muted">{notice}</p>}
    </div>
  </PrivateConsoleFrame>;
}
