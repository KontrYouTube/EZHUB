import { useEffect,useState } from 'react';
import { Button, Input, Panel } from '@/ui';
import { clubApi, type ClubSettings, type ClubPolicy } from '@/api';
import { describe } from '@/errors';
import { HomeCatalogPolicy } from '@/HomeCatalogPolicy';
const programs=[['Steam','steam.exe'],['Riot Client','RiotClientServices.exe'],['Roblox','RobloxPlayerBeta.exe'],['Google Chrome','chrome.exe']] as const;

export function PrivateSettings({onBranding,policyOnly=false}:{onBranding:(settings:ClubSettings)=>void;policyOnly?:boolean}):JSX.Element{
 const [policy,setPolicy]=useState<ClubPolicy|null>(null);const [settings,setSettings]=useState<ClubSettings|null>(null);const [name,setName]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);
 useEffect(()=>{void Promise.all([clubApi.policy(),clubApi.settings()]).then(([p,s])=>{setPolicy(p);setSettings(s);setName(s.branding.clubName);}).catch(e=>setError(describe(e)));},[]);
 async function changeProgram(exe:string,deny:boolean){
  if(!policy||busy||policy.policy.processAllowlist.mode!=='deny')return;
  if(deny&&!window.confirm('Ограничить запуск этого приложения на игровых ПК? Открытое приложение может завершиться.'))return;
  setBusy(true);setError('');
  try{const latest=await clubApi.policy();if(latest.policy.processAllowlist.mode!=='deny')throw new Error('Режим политики изменился; обновите настройки.');const patterns=latest.policy.processAllowlist.patterns.filter(p=>p.toLowerCase()!==exe.toLowerCase());if(deny)patterns.push(exe);setPolicy(await clubApi.savePolicy({...latest.policy,processAllowlist:{...latest.policy.processAllowlist,patterns}}));}catch(e){setError(describe(e));}finally{setBusy(false);}
 }
 async function storage(allowStorage:boolean){
  if(!policy||busy)return;
  if(allowStorage&&!window.confirm('Разрешить USB-накопители для игровых ПК?'))return;
  setBusy(true);setError('');
  try{const latest=await clubApi.policy();setPolicy(await clubApi.savePolicy({...latest.policy,usb:{...latest.policy.usb,allowStorage}}));}catch(e){setError(describe(e));}finally{setBusy(false);}
 }
 async function saveName(){
  if(!settings||busy||!name.trim())return;setBusy(true);setError('');
  try{const latest=await clubApi.settings();await clubApi.saveSettings({branding:{...latest.branding,clubName:name.trim()}});const s=await clubApi.settings();setSettings(s);onBranding(s);}catch(e){setError(describe(e));}finally{setBusy(false);}
 }
 return <HomeCatalogPolicy policyOnly={policyOnly} policy={policy} setPolicy={setPolicy} settings={settings} name={name} setName={setName} busy={busy} setBusy={setBusy} error={error} setError={setError} saveName={saveName} fallback={
 <div className="grid gap-4 lg:grid-cols-2">
  <Panel edge className="rounded-xl p-5"><h2 className="mb-3 font-display text-lg text-hi">Разрешённые приложения</h2>
   <p className="mb-4 text-sm text-muted">Меняет только точные правила запрета указанных программ. Остальные действующие ограничения и все политики Windows сохраняются. Изменения применяются агентом после синхронизации.</p>
   {policy?programs.map(([label,exe])=>{const deny=policy.policy.processAllowlist.patterns.some(p=>p.toLowerCase()===exe.toLowerCase());return <div key={exe} className="flex items-center justify-between gap-3 border-b border-accent/10 py-3 last:border-0"><span>{label}</span><Button variant={deny?'secondary':'ghost'} disabled={busy||policy.policy.processAllowlist.mode!=='deny'} onClick={()=>void changeProgram(exe,!deny)}>{deny?'Разрешить':'Добавить запрет'}</Button></div>}):<p className="text-muted">Получение политики…</p>}
   {policy&&policy.policy.processAllowlist.mode!=='deny'&&<p className="mt-3 text-sm text-muted">Для действующей строгой allow-list политики режим не меняется автоматически.</p>}
  </Panel>
  <Panel edge className="rounded-xl p-5"><h2 className="mb-3 font-display text-lg text-hi">Ограничения и настройки</h2>
   {settings&&<div className="mb-5 flex flex-col gap-2"><label className="text-sm text-muted">Название клуба<Input value={name} maxLength={64} onChange={e=>setName(e.target.value)}/></label><Button variant="secondary" disabled={busy||!name.trim()} onClick={()=>void saveName()}>Сохранить название</Button></div>}
   {policy&&<div className="flex items-center justify-between gap-3 border-y border-accent/10 py-3"><span>USB-накопители</span><Button variant="secondary" disabled={busy} onClick={()=>void storage(!policy.policy.usb.allowStorage)}>{policy.policy.usb.allowStorage?'Запретить':'Разрешить'}</Button></div>}
   <p className="mt-4 text-sm text-muted">Игровые сессии без времени. Браузерные загрузки требуют отдельного разрешения. Сетевые адаптеры, Defender, UAC и брандмауэр не изменяются.</p>
   {error&&<p role="alert" className="mt-3 text-danger-ink text-sm">{error}</p>}
  </Panel>
 </div>}/>;
}
