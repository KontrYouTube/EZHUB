import type { Env } from './env';
import { cashiersEnabled, privateFeatures, usageEnabled } from './env';
import { HttpError, json, readJson } from './http';
import { requireOperator, requireDevice, requirePlayer, sha256, type ConsolePrincipal, type Device, type Session, type User } from './auth';
import { sendAdminCommand } from './device';
import { homeAdminApps, homeDeviceApps, mergeHomePolicy } from './catalog-policy';
import { handleHomePcDownloads } from './pc-download-policy';
import { homeBranding, homeFeatures, homeShellClub, mergeHomeBranding } from './home-branding';
import {sanitizeClubInventory,sanitizeAcSleepPolicy} from './device-wire';

const now=()=>new Date().toISOString();
const zero={amount:0,currency:'KZT'};
const noContent=()=>new Response(null,{status:204});
const fail=(status:number,code:string,message:string):never=>{throw new HttpError(status,code,message)};
const notFound=()=>fail(404,'notFound','Not found');
const own=(condition:boolean)=>{if(!condition) fail(403,'forbidden','Resource belongs to another account or PC')};
const parse=(value:unknown,fallback:any=null):any=>{try{return typeof value==='string'?JSON.parse(value):fallback}catch{return fallback}};
const pcName=(d:Device)=>d.approved && d.number>=1&&d.number<=5?'EZ'+d.number:d.machine_name;
const isOnline=(at:unknown)=>typeof at==='string'&&Date.now()-Date.parse(at)<120000;
type Row=Record<string,any>;
const readObject=async(req:Request,max:number):Promise<Row>=>{const body=await readJson<unknown>(req,max);if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'validation','Object required');return body as Row};
const one=(env:Env,sql:string,...values:unknown[])=>env.DB.prepare(sql).bind(...values).first<Row>();
const all=async(env:Env,sql:string,...values:unknown[])=> (await env.DB.prepare(sql).bind(...values).all<Row>()).results;
const settings=async(env:Env)=>{const row=await one(env,'SELECT * FROM club_settings WHERE id=1');if(!row)throw Error('Missing club settings migration');return row};
const event=(env:Env,kind:string,operator:ConsolePrincipal,pcId:string|null)=>operator.role==='cashier'
 ?env.DB.prepare('INSERT INTO club_events(id,kind,cashier_id,pc_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),kind,operator.id,pcId,now())
 :env.DB.prepare('INSERT INTO club_events(id,kind,user_id,pc_id,at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),kind,operator.id,pcId,now());
export function sessionDto(s:Session){return {id:s.id,userId:s.user_id,pcId:s.pc_id,state:s.ended_at?'ended':'active',startedAt:s.started_at,endsAt:null,pausedAt:null,tariffId:'00000000-0000-0000-0000-000000000000',secondsLeft:s.ended_at?0:-1,secondsUsed:Math.min(2147483647,Math.max(0,Math.floor((Date.parse(s.ended_at??now())-Date.parse(s.started_at))/1000))),cost:zero,isPrepaid:false,warningsSent:[],payAtDesk:false,guestCode:false,privateClub:true}}
export function userDto(u:User){return {id:u.id,username:u.username,displayName:u.display_name,avatarUrl:null,role:u.role,balance:zero,loyaltyLevel:0,loyaltyPoints:0,createdAt:u.created_at,lastSeenAt:null,locale:'ru',flags:[],bonus:null,birthDate:null}}
const pcView=(d:Device,state:Row|null,sessionId:string|null)=>{
 const online=isOnline(state?.last_heartbeat_at);
 const status=!online?'offline':!d.approved||d.maintenance?'maintenance':sessionId?(state?.status==='locked'?'locked':'busy'):'free';
 return {id:d.id,name:pcName(d),zone:'Standard',number:d.number,hwid:d.hwid,ipAddress:d.ip_address,status,currentSessionId:sessionId,agentVersion:d.agent_version,shellVersion:d.shell_version,lastHeartbeatAt:state?.last_heartbeat_at??d.last_seen_at??'1970-01-01T00:00:00.000Z'};
};
export async function pcDto(d:Device,env:Env){const state=await one(env,'SELECT * FROM device_state WHERE pc_id=?',d.id);const session=await one(env,'SELECT id FROM sessions WHERE pc_id=? AND ended_at IS NULL',d.id);return pcView(d,state,session?.id??null)}
export async function clubVersions(env:Env){const row=await settings(env);return {configVersion:Number(row.version),policyVersion:Number(row.policy_version),catalogVersion:String(row.catalog_version)}}
export async function buildConfig(d:Device,env:Env){const row=privateFeatures(env)?await one(env,'SELECT s.*,COALESCE(p.allow_guest_downloads,0) AS allow_guest_downloads FROM club_settings s LEFT JOIN home_pc_downloads p ON p.pc_id=? WHERE s.id=1',d.id):await settings(env);if(!row)throw Error('Missing club settings migration');const branding=parse(row.branding_json,{});return {version:row.version,pcName:pcName(d),zone:'Standard',number:d.number,session:{heartbeatSec:env.MODE==='local'?5:60,graceSec:90,privateClub:true,warningMinutes:[],autoLockOnIdleSec:0},offline:{maxOfflineMinutes:240,privateClub:true,minorCurfew:{enabled:false}},games:{accountPool:{enabled:false},cloudSave:{enabled:false},playerSettings:{enabled:false},browser:{incognito:true,...(privateFeatures(env)?{allowGuestDownloads:!!d.approved&&row.allow_guest_downloads===1}:{})}},shell:{theme:branding.theme??'default',features:{shop:false,chat:false,booking:false,tournaments:false,topup:false,qrLogin:false,apps:true,profile:true,callAdmin:true,lockScreenPower:false},idle:{timeoutSec:0},club:privateFeatures(env)?homeShellClub(branding):{name:branding.clubName,accent:branding.accent??null,selfSignup:false}},updates:{enabled:false},themes:[]}}
export async function buildPolicies(_d:Device,env:Env){return parse((await settings(env)).policy_json,{})}
const ruleNames=['steam.exe','riotclientservices.exe','robloxplayerbeta.exe','chrome.exe'];
const canonical=(o:any):string=>JSON.stringify(o&&typeof o==='object'&&!Array.isArray(o)?Object.fromEntries(Object.keys(o).filter(k=>o[k]!==undefined).sort().map(k=>[k,JSON.parse(canonical(o[k]))])):Array.isArray(o)?o.map(x=>JSON.parse(canonical(x))):o);
export function mergePrivatePolicy(old:Row,requested:Row){
 if(!requested||requested.version!==old.version||!Array.isArray(requested.processAllowlist?.patterns)||requested.processAllowlist.mode!=='deny'||typeof requested.usb?.allowStorage!=='boolean') fail(409,'conflict','Policy version or allowed fields invalid');
 const next=structuredClone(old);
 for(const p of requested.processAllowlist.patterns)if(typeof p!=='string')fail(400,'validation','Invalid policy pattern');
 const base=(patterns:string[])=>patterns.filter(p=>!ruleNames.includes(p.toLowerCase()));
 if(canonical(base(old.processAllowlist.patterns))!==canonical(base(requested.processAllowlist.patterns)))fail(400,'validation','Policy cannot change security patterns');
 const launcherRules=requested.processAllowlist.patterns.filter((p:string)=>ruleNames.includes(p.toLowerCase())).map((p:string)=>p.toLowerCase());
 if(new Set(launcherRules).size!==launcherRules.length)fail(400,'validation','Duplicate launcher policy');
 next.processAllowlist.patterns=requested.processAllowlist.patterns;
 next.usb.allowStorage=requested.usb.allowStorage;
 if(canonical({...requested,updatedAt:old.updatedAt})!==canonical(next)) fail(400,'validation','Policy may change only launcher and USB controls');
 return next;
}
const callsSql='SELECT c.*,d.number,d.machine_name,d.approved FROM admin_calls c JOIN devices d ON d.id=c.pc_id';
const callDto=(r:Row)=>({id:r.id,pcId:r.pc_id,pcName:r.approved?'EZ'+r.number:r.machine_name,pcNumber:r.number,user:r.user_id?{id:r.user_id,displayName:r.username}:null,category:r.category,message:r.message,source:r.source,at:r.received_at,status:r.status,repeat:false,ackedBy:r.acked_by,ackedAt:r.acked_at,resolvedAt:r.resolved_at});
async function makeCall(env:Env,d:Device,body:Row,user:Row|null,source:string,idempotencyKey:string|null){
 if(idempotencyKey&&idempotencyKey.length>128)fail(400,'validation','Invalid request identity');
 const at=Date.parse(body.at);
 if(!Number.isFinite(at)||at>Date.now()+300000)fail(400,'validation','Invalid call timestamp');
 if(!['help','technical','order','other'].includes(body.category))fail(400,'validation','Invalid call category');
 const stamp=new Date(at).toISOString();const message=typeof body.message==='string'?body.message.slice(0,500):null;
 const id=crypto.randomUUID(),received=now();
 await env.DB.batch([
 env.DB.prepare('INSERT OR IGNORE INTO admin_calls(id,pc_id,user_id,username,category,message,source,at,received_at,status,idempotency_key) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(id,d.id,user?.id??null,user?.username??null,body.category,message,source,stamp,received,'open',idempotencyKey),
 env.DB.prepare("INSERT INTO club_events(id,kind,user_id,pc_id,at) SELECT ?, 'adminCall',user_id,pc_id,received_at FROM admin_calls WHERE id=?").bind(crypto.randomUUID(),id)]);
 const call=await one(env,'SELECT * FROM admin_calls WHERE pc_id=? AND (at=? OR idempotency_key=?)',d.id,stamp,idempotencyKey);
 if(!call)throw Error('Call not persisted');
 const queue=await one(env,"SELECT COUNT(*) AS n FROM admin_calls WHERE status='open' AND received_at<=?",call.received_at);
 return {ticketId:call.id,createdAt:call.received_at,queuePosition:Number(queue?.n??0)};
}
export async function recordTelemetryCall(env:Env,d:Device,item:Row){
 const data=item.data??item.payload??item; if(data.pcId&&data.pcId!==d.id)return;
 const user=await one(env,'SELECT u.id,u.username FROM sessions s JOIN users u ON s.user_id=u.id WHERE s.pc_id=? AND s.ended_at IS NULL',d.id);
 await makeCall(env,d,{...data,at:data.at??item.at,category:data.category??'help'},user,'telemetry',null);
}
const hallRows=async(env:Env)=>all(env,'SELECT d.*,ds.status AS device_status,ds.last_heartbeat_at,ds.shell_connected,ds.last_metrics_json,ds.readiness_json, (SELECT t.error_code FROM update_targets t WHERE t.pc_id=d.id AND t.credential_version=d.credentials_version ORDER BY t.updated_at DESC LIMIT 1) AS last_update_error, (SELECT t.updated_at FROM update_targets t WHERE t.pc_id=d.id AND t.credential_version=d.credentials_version ORDER BY t.updated_at DESC LIMIT 1) AS last_update_at,s.id AS sid,s.user_id AS suid,s.started_at AS started,s.private_admin,u.username,u.display_name,u.role,u.created_at FROM devices d LEFT JOIN device_state ds ON ds.pc_id=d.id LEFT JOIN sessions s ON s.pc_id=d.id AND s.ended_at IS NULL LEFT JOIN users u ON u.id=s.user_id WHERE d.deleted_at IS NULL ORDER BY d.number LIMIT 50');
const hallView=(r:Row,home=false)=>{const d=r as Device;const base=pcView(d,{...r,status:r.device_status},r.sid??null);const {hwid,...pc}=base;const ready=parse(r.readiness_json);return {...pc,maintenanceEnabled:!!d.maintenance,shellConnected:r.shell_connected==null?null:!!r.shell_connected,readinessState:['ready','preparing','notReady'].includes(ready?.state)?ready.state:null,clubInventory:sanitizeClubInventory(ready?.clubInventory),acSleepPolicy:sanitizeAcSleepPolicy(ready?.acSleepPolicy),offlineQueue:Number.isSafeInteger(ready?.offlineQueue)&&ready.offlineQueue>=0?ready.offlineQueue:null,lastUpdateError:typeof r.last_update_error==='string'?r.last_update_error:null,lastUpdateAt:r.last_update_at??null,x:0,y:0,rotation:0,device:null,hardware:parse(d.hardware,null),metrics:parse(r.last_metrics_json),approved:!!d.approved,...(home?{homeDownloadPolicy:true}:{}),macAddress:d.mac_address,network:parse(d.network),kioskAlert:parse(r.readiness_json)?.kioskAlert??null}};
async function handleAdmin(req:Request,env:Env,path:string,method:string):Promise<Response|null>{
 const matches=path.match(/^\/api\/v1\/admin\/(pcs|calls)\/([^/]+)(?:\/(command|ack|resolve|maintenance))?$/);
 if(path==='/api/v1/admin/private-apps'&&privateFeatures(env)){const a=await requireOperator(req,env);return homeAdminApps(req,env,a);}
 if(!matches&&!['/api/v1/admin/pcs','/api/v1/admin/overview','/api/v1/admin/club','/api/v1/admin/policy','/api/v1/admin/private-events'].includes(path))return null;
 const admin=await requireOperator(req,env);
 if(path==='/api/v1/admin/pcs'&&method==='GET')return json({items:(await hallRows(env)).map(r=>hallView(r,privateFeatures(env))),zones:[],plan:null});
 if(path==='/api/v1/admin/overview'&&method==='GET'){
 const rows=await hallRows(env),seats=rows.map(r=>({pc:hallView(r,privateFeatures(env)),session:r.sid?sessionDto({id:r.sid,pc_id:r.id,user_id:r.suid,started_at:r.started,ended_at:null,end_reason:null,private_admin:r.private_admin}):null,user:r.suid?{id:r.suid,username:r.username,displayName:r.display_name,role:r.role,balance:zero}:null,signedIn:!!r.sid}));
 return json({at:now(),club:{free:seats.filter(s=>s.pc.approved&&s.pc.status==='free').length,total:seats.filter(s=>s.pc.approved).length},seats,tariffs:[],users:admin.role==='cashier'?[]:(await all(env,'SELECT id,username,display_name,role,created_at FROM users WHERE deleted_at IS NULL ORDER BY username')).map(r=>userDto(r as User)),zones:[],calls:(await all(env,callsSql+" WHERE c.status<>'resolved' ORDER BY received_at DESC LIMIT 100")).map(callDto)});
 }
 if(matches?.[1]==='pcs'){
 const d=await one(env,'SELECT * FROM devices WHERE id=? AND deleted_at IS NULL',matches[2]);if(!d)return notFound();
 if(method==='PATCH'&&matches[3]==='maintenance'){
  if(admin.role!=='admin')fail(403,'forbidden','Only an administrator can change maintenance');
  if(!d.approved||d.number<1||d.number>5)fail(409,'conflict','Only approved club PCs can be changed');
  const body=await readObject(req,256);
  if(Object.keys(body).length!==1||typeof body.enabled!=='boolean')fail(400,'validation','Expected maintenance state');
  const tokenHash=await sha256((req.headers.get('Authorization')??'').replace(/^Bearer /i,''));
  const change=await env.DB.prepare("UPDATE devices SET maintenance=? WHERE id=? AND deleted_at IS NULL AND approved=1 AND number=? AND credentials_version=? AND EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=?)").bind(body.enabled?1:0,d.id,d.number,d.credentials_version,admin.id,admin.auth_version,tokenHash).run();
  if(!change.meta.changes)fail(409,'conflict','PC or operator changed; refresh');
  await event(env,body.enabled?'pcMaintenanceEnabled':'pcMaintenanceDisabled',admin,d.id).run();
  return json({enabled:body.enabled});
 }
 if(method==='DELETE'&&!matches[3]&&privateFeatures(env)){
  if(admin.role!=='admin')fail(403,'forbidden','Only an administrator can remove a PC');
  if(!d.approved||d.number<1||d.number>5)fail(409,'conflict','Use enrollment management for pending devices');
  const at=now(),cutoff=new Date(Date.now()-120000).toISOString(),archivedHwid='retired:'+crypto.randomUUID();
  const tokenHash=await sha256((req.headers.get('Authorization')??'').replace(/^Bearer /i,''));
  try{await env.DB.batch([
    env.DB.prepare("UPDATE devices SET deleted_at=?,hwid=?,machine_name=?,number=(SELECT max(coalesce(max(number),999),999)+1 FROM devices),approved=0,signing_secret=NULL,credentials_version=credentials_version+1 WHERE id=? AND deleted_at IS NULL AND approved=1 AND number=? AND credentials_version=? AND (last_seen_at IS NULL OR last_seen_at<=?) AND NOT EXISTS(SELECT 1 FROM device_state WHERE pc_id=devices.id AND last_heartbeat_at>?) AND NOT EXISTS(SELECT 1 FROM enrollment_keys WHERE pc_id=devices.id AND completed_at IS NULL AND revoked_at IS NULL AND expires_at>?) AND EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=?)")
      .bind(at,archivedHwid,pcName(d as Device),d.id,d.number,d.credentials_version,cutoff,cutoff,at,admin.id,admin.auth_version,tokenHash),
    env.DB.prepare("INSERT INTO enrollment_transition_guard(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM devices WHERE id=? AND deleted_at=? AND hwid=?) THEN 1 ELSE 0 END").bind(d.id,at,archivedHwid),
    env.DB.prepare("UPDATE sessions SET ended_at=?,end_reason='deviceRemoved' WHERE pc_id=? AND ended_at IS NULL").bind(at,d.id),
    env.DB.prepare('DELETE FROM user_tokens WHERE pc_id=?').bind(d.id),
    env.DB.prepare('DELETE FROM refresh_tokens WHERE pc_id=?').bind(d.id),
    env.DB.prepare("UPDATE admin_calls SET status='resolved',resolved_at=? WHERE pc_id=? AND status<>'resolved'").bind(at,d.id),
    env.DB.prepare('UPDATE club_settings SET version=version+1,updated_at=? WHERE id=1').bind(at),event(env,'pcDelete',admin,d.id),
    env.DB.prepare('DELETE FROM enrollment_transition_guard')
  ])}catch{fail(409,'conflict','PC is online, enrollment pending, or state changed; refresh before removing')}
  return noContent();
 }

 if(method==='PATCH'&&!matches[3]){
 const b=await readObject(req,8192);if(!Number.isInteger(b.number)||b.number<1||b.number>5||b.name!=='EZ'+b.number||typeof b.maintenance!=='boolean')fail(400,'validation','Choose EZ1 to EZ5');
 if(d.approved&&admin.role!=='admin'&&Boolean(d.maintenance)!==b.maintenance)fail(403,'forbidden','Only an administrator can change maintenance');
 const at=now(),marker=crypto.randomUUID(),operatorToken=await sha256((req.headers.get('Authorization')??'').replace(/^Bearer /i,''));
 // Scoped pending enrollment must be explicitly approved by an administrator on its intended seat.
 // Ordinary legacy approvals cannot steal another live reservation.
 const ownEnrollment=await one(env,'SELECT id,number,expires_at,revoked_at FROM enrollment_keys WHERE pc_id=? AND completed_at IS NULL',d.id);
 if(ownEnrollment&&admin.role!=='admin')fail(403,'forbidden','Only an administrator can approve scoped enrollment');
 if(ownEnrollment&&(ownEnrollment.number!==b.number||ownEnrollment.revoked_at||ownEnrollment.expires_at<=at))fail(409,'conflict','Enrollment seat or validity mismatch');
 try{await env.DB.batch([
   env.DB.prepare("UPDATE devices SET approved=1,number=?,maintenance=?,approval_marker=? WHERE id=? AND deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM enrollment_keys k WHERE k.pc_id=devices.id AND k.completed_at IS NULL AND (k.number<>? OR k.revoked_at IS NOT NULL OR k.expires_at<=? OR ?=0)) AND NOT EXISTS(SELECT 1 FROM enrollment_keys k WHERE k.number=? AND k.completed_at IS NULL AND k.revoked_at IS NULL AND k.expires_at>? AND (k.pc_id IS NULL OR k.pc_id<>devices.id)) AND (NOT EXISTS(SELECT 1 FROM enrollment_keys k WHERE k.pc_id=devices.id AND k.completed_at IS NULL) OR EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=?))").bind(b.number,b.maintenance?1:0,marker,d.id,b.number,at,admin.role==='admin'?1:0,b.number,at,admin.id,admin.auth_version,operatorToken),
   env.DB.prepare("INSERT INTO enrollment_transition_guard(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM devices WHERE id=? AND approval_marker=?) THEN 1 ELSE 0 END").bind(d.id,marker),
   env.DB.prepare('UPDATE club_settings SET version=version+1,updated_at=? WHERE id=1').bind(at),event(env,'pcUpdate',admin,d.id),
   env.DB.prepare('DELETE FROM enrollment_transition_guard')
 ])}catch{fail(409,'conflict','PC number already assigned, reserved or enrollment invalid')}
 const fresh=await one(env,'SELECT * FROM devices WHERE id=?',d.id);return json(await pcDto(fresh as Device,env));
 }
 if(method==='POST'&&matches[3]==='command'){const b=await readObject(req,8192);if(!d.approved||!['lock','unlock','reboot','shutdown','message'].includes(b.kind))fail(400,'validation','Unsupported command');if(b.kind==='message'&&(typeof b.text!=='string'||!b.text.trim()||b.text.length>500))fail(400,'validation','Invalid message');await event(env,'pcCommand',admin,d.id).run();return json(await sendAdminCommand(env,d as Device,b.kind,b.text));}
 }
 if(matches?.[1]==='calls'&&method==='POST'&&['ack','resolve'].includes(matches[3]??'')){
 const c=await one(env,'SELECT * FROM admin_calls WHERE id=?',matches[2]);if(!c)return notFound(); const ack=matches[3]==='ack',body=await readObject(req,8192);
 const result=await (admin.role==='cashier'
  ?env.DB.prepare(ack?"UPDATE admin_calls SET status='acked',acked_at=?,acked_by_cashier_id=? WHERE pc_id=? AND received_at<=? AND status='open'":"UPDATE admin_calls SET status='resolved',resolved_at=?,acked_by_cashier_id=CASE WHEN acked_by IS NULL THEN COALESCE(acked_by_cashier_id,?) ELSE acked_by_cashier_id END WHERE pc_id=? AND received_at<=? AND status<>'resolved'")
  :env.DB.prepare(ack?"UPDATE admin_calls SET status='acked',acked_at=?,acked_by=? WHERE pc_id=? AND received_at<=? AND status='open'":"UPDATE admin_calls SET status='resolved',resolved_at=?,acked_by=COALESCE(acked_by,?) WHERE pc_id=? AND received_at<=? AND status<>'resolved'")).bind(now(),admin.id,c.pc_id,c.received_at).run();
 let notified:boolean|null=null;
 if(result.meta.changes){await event(env,ack?'adminCallAck':'adminCallResolved',admin,c.pc_id).run();
 if(ack&&body.notify===true){const device=await one(env,'SELECT * FROM devices WHERE id=?',c.pc_id);if(device?.approved&&c.status==='open'){try{notified=(await sendAdminCommand(env,device as Device,'message','Администратор принял вызов.')).ack.ok}catch{notified=false}}}}
 return json({call:callDto((await one(env,callsSql+' WHERE c.id=?',c.id))!),notified});
 }
 if(path==='/api/v1/admin/club'){
 const row=await settings(env);let branding=parse(row.branding_json,{});
 if(method==='PATCH'){
  if(privateFeatures(env)){
   const b=await readObject(req,950000);
   if(Object.keys(b).length!==1||!('branding' in b))fail(400,'validation','Only customization is supported here');
   branding=mergeHomeBranding(branding,b.branding);
  }else{const b=await readObject(req,8192),n=b.branding?.clubName;if(typeof n!=='string'||!n.trim()||n.trim().length>64)fail(400,'validation','Invalid club name');branding.clubName=n.trim();}
  const result=await env.DB.prepare('UPDATE club_settings SET branding_json=?,version=version+1,updated_at=? WHERE id=1 AND version=?').bind(JSON.stringify(branding),now(),row.version).run();
  if(!result.meta.changes)fail(409,'conflict','Settings changed');
 }
 if(method==='GET'||method==='PATCH')return json(privateFeatures(env)?{branding:homeBranding(branding),features:homeFeatures,homeCustomization:true,usageEnabled:usageEnabled(env)}:{branding});
 }
 if(path==='/api/v1/admin/policy'){
 const row=await settings(env);let policy=parse(row.policy_json,{}),custom=!!row.policy_custom;
 if(method==='PUT'){policy=(privateFeatures(env)?mergeHomePolicy:mergePrivatePolicy)(policy,await readObject(req,32768));policy.version=Number(row.policy_version)+1;policy.updatedAt=now();const result=await env.DB.prepare('UPDATE club_settings SET policy_json=?,policy_version=?,policy_custom=1,updated_at=? WHERE id=1 AND policy_version=?').bind(JSON.stringify(policy),policy.version,policy.updatedAt,row.policy_version).run();if(!result.meta.changes)fail(409,'conflict','Policy changed');custom=true;await event(env,'policySave',admin,null).run();}
 if(method==='DELETE'&&privateFeatures(env)){
  const requested=structuredClone(policy);
  requested.explorer={disableTaskManager:true,disableRun:true,disableSettings:true,hideTaskbar:true,disableAltTab:true,disableWinKey:true,blockedKeyCombos:['Ctrl+Shift+Esc','Ctrl+Esc','Win+R','Win+E','Win+I','Win+D','Win+L','Win+Tab','Alt+F4','Alt+Esc']};
  requested.usb.allowStorage=false;requested.kiosk.allowVirtualKeyboard=false;
  policy=mergeHomePolicy(policy,requested);policy.version=Number(row.policy_version)+1;policy.updatedAt=now();
  const result=await env.DB.prepare('UPDATE club_settings SET policy_json=?,policy_version=?,policy_custom=0,updated_at=? WHERE id=1 AND policy_version=?').bind(JSON.stringify(policy),policy.version,policy.updatedAt,row.policy_version).run();if(!result.meta.changes)fail(409,'conflict','Policy changed');
  custom=false;await event(env,'policyReset',admin,null).run();
 }
 if(method==='GET'||method==='PUT'||(method==='DELETE'&&privateFeatures(env)))return json({policy,custom});
 }
 if(path==='/api/v1/admin/private-events'&&method==='GET'){
 const rows=cashiersEnabled(env)?await all(env,"SELECT e.id,e.kind,e.at,COALESCE(c.archived_username,c.login_name,c.username,u.archived_username,u.username) AS username,d.number,d.machine_name,d.approved FROM (SELECT id,kind,at,user_id,cashier_id,pc_id FROM club_events UNION ALL SELECT id,kind,at,user_id,cashier_id,pc_id FROM auth_events UNION ALL SELECT ev.id,'download:'||ev.action,ev.at,r.user_id,CASE WHEN ev.actor_kind='admin' THEN ev.actor_id ELSE NULL END,r.pc_id FROM download_request_events ev JOIN download_requests r ON r.id=ev.request_id) e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN cashiers c ON c.id=e.cashier_id LEFT JOIN devices d ON d.id=e.pc_id ORDER BY julianday(e.at) DESC,e.id DESC LIMIT 200"):await all(env,"SELECT e.id,e.kind,e.at,COALESCE(u.archived_username,u.username) AS username,d.number,d.machine_name,d.approved FROM (SELECT id,kind,at,user_id,pc_id FROM club_events UNION ALL SELECT id,kind,at,user_id,pc_id FROM auth_events UNION ALL SELECT ev.id,'download:'||ev.action,ev.at,r.user_id,r.pc_id FROM download_request_events ev JOIN download_requests r ON r.id=ev.request_id) e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN devices d ON d.id=e.pc_id ORDER BY julianday(e.at) DESC,e.id DESC LIMIT 200");
 return json({items:rows.map(r=>({id:r.id,action:r.kind==='sessionEnded'?'sessionEnd':r.kind,at:r.at,username:r.username,pcName:r.approved?'EZ'+r.number:r.machine_name}))});
 }
 return fail(405,'methodNotAllowed','Method not allowed');
}
export async function handleClub(req:Request,env:Env):Promise<Response|null>{
 const url=new URL(req.url),path=url.pathname,method=req.method;
 const pcDownload=await handleHomePcDownloads(req,env,path);if(pcDownload)return pcDownload;
 if(path.startsWith('/api/v1/admin/'))return handleAdmin(req,env,path,method);
 const sessionPath=path.match(/^\/api\/v1\/sessions\/([^/]+)(?:\/(end|events|handoff))?$/);
 const userPath=path.match(/^\/api\/v1\/users\/([^/]+)(?:\/(prefs))?$/);
 const pcPath=path.match(/^\/api\/v1\/pcs\/([^/]+)$/);
 const gamePath=path.match(/^\/api\/v1\/games\/([^/]+)(?:\/(launch-report))?$/);
 if(!sessionPath&&!userPath&&!pcPath&&!gamePath&&!['/api/v1/pcs','/api/v1/games','/api/v1/apps','/api/v1/support/call-admin'].includes(path))return null;
 const d=await requireDevice(req,env);
 if(path==='/api/v1/support/call-admin'&&method==='POST'){
 const b=await readObject(req,8192);own(b.pcId===d.id); const player=req.headers.has('X-User-Token')?await requirePlayer(req,env,d):null;
 if(b.userId)own(player?.id===b.userId);
 return json(await makeCall(env,d,b,player,'direct',req.headers.get('Idempotency-Key')),201);
 }
 if(pcPath&&method==='GET'){own(pcPath[1]===d.id);return json(await pcDto(d,env))}
 if(path==='/api/v1/pcs'&&method==='GET')return json({items:[await pcDto(d,env)]});
 if(path==='/api/v1/sessions/current'&&method==='GET'){own(url.searchParams.get('pcId')===d.id);const s=await one(env,'SELECT * FROM sessions WHERE pc_id=? AND ended_at IS NULL',d.id);return s?json(sessionDto(s as Session)):noContent()}
 if(sessionPath){
 const s=await one(env,'SELECT * FROM sessions WHERE id=?',sessionPath[1]);if(!s)return notFound();
 if(method==='GET'&&sessionPath[2]==='handoff'){const p=await requirePlayer(req,env,d);own(s.user_id===p.id);return json({sessionId:s.id,released:!!s.ended_at})}
 own(s.pc_id===d.id);
 if(method==='GET'&&!sessionPath[2])return json(sessionDto(s as Session));
 if(method==='POST'&&sessionPath[2]==='end'){
 const b=await readObject(req,8192);
 if(!['user','admin','agentRestart','error'].includes(b.reason))fail(403,'forbidden','Automatic timeout disabled');
 if(b.reason==='user'){if(s.ended_at){return json({session:sessionDto(s as Session),charged:zero,refunded:zero})}const p=await requirePlayer(req,env,d);own(p.session_id===s.id)}
 if(!s.ended_at){const stamp=now();await env.DB.batch([env.DB.prepare("INSERT INTO club_events(id,kind,user_id,pc_id,at) SELECT ?, 'sessionEnd',user_id,pc_id,? FROM sessions WHERE id=? AND ended_at IS NULL").bind(crypto.randomUUID(),stamp,s.id),env.DB.prepare('UPDATE sessions SET ended_at=?,end_reason=? WHERE id=? AND ended_at IS NULL').bind(stamp,b.reason,s.id)])}
 return json({session:sessionDto((await one(env,'SELECT * FROM sessions WHERE id=?',s.id)) as Session),charged:zero,refunded:zero});
 }
 if(method==='POST'&&sessionPath[2]==='events'){
 const payload=await readJson<Row|Row[]>(req,65536),events=Array.isArray(payload)?payload:payload?.events;if(!Array.isArray(events)||events.length>100)fail(400,'validation','Invalid events');
 const statements:D1PreparedStatement[]=[];
 for(const e of events){if(!e||typeof e!=='object'||e.sessionId!==s.id||!['started','locked','unlocked','ended'].includes(e.type)||!Number.isFinite(Date.parse(e.at)))continue;const stamp=new Date(e.at).toISOString(),reason=e.data?.reason;
 if(e.type==='ended'&&!['user','admin','agentRestart','error'].includes(reason))continue;
 if(Date.parse(stamp)<Date.parse(s.started_at)||Date.parse(stamp)>Date.now()+300000)continue;
 statements.push(env.DB.prepare('INSERT OR IGNORE INTO session_events(session_id,event_id,pc_id,type,at,data_json) VALUES(?,?,?,?,?,?)').bind(s.id,e.type+':'+stamp,d.id,e.type,stamp,e.type==='ended'?JSON.stringify({reason}):null));
 if(e.type==='ended'){statements.push(env.DB.prepare("INSERT INTO club_events(id,kind,user_id,pc_id,at) SELECT ?, 'sessionEnd',user_id,pc_id,? FROM sessions WHERE id=? AND ended_at IS NULL").bind(crypto.randomUUID(),stamp,s.id),env.DB.prepare('UPDATE sessions SET ended_at=?,end_reason=? WHERE id=? AND ended_at IS NULL').bind(stamp,reason,s.id));}}
 if(statements.length)await env.DB.batch(statements);return noContent();
 }
 }
 if(userPath){const p=await requirePlayer(req,env,d);own(p.id===userPath[1]);if(method==='GET'&&!userPath[2])return json(userDto(p));if(userPath[2]==='prefs'){
 const row=await one(env,'SELECT prefs_json FROM player_prefs WHERE user_id=?',p.id),prefs=parse(row?.prefs_json,{});
 if(method==='GET')return json(prefs);
 if(method==='PUT'){
 const b=await readObject(req,16384),allowed=['theme','locale','volume','muted','uiSounds','showMetricsOverlay','favorites','mouse'];
 for(const [k,v] of Object.entries(b)){if(!allowed.includes(k))fail(400,'validation','Unknown preference');if(v===null)continue;
 if(k==='theme'&&(typeof v!=='string'||v.length>64)||k==='locale'&&!['ru','en','uz'].includes(v)||k==='volume'&&(!Number.isInteger(v)||v<0||v>100)||['muted','uiSounds','showMetricsOverlay'].includes(k)&&typeof v!=='boolean'||k==='favorites'&&(!Array.isArray(v)||v.length>60||v.some((x:any)=>typeof x!=='string'||x.length>64))||k==='mouse'&&(!v||!Number.isInteger(v.speed)||v.speed<1||v.speed>20||typeof v.enhancePrecision!=='boolean'||!Number.isInteger(v.doubleClickMs)||v.doubleClickMs<200||v.doubleClickMs>900))fail(400,'validation','Invalid preference');
 prefs[k]=v;}
 await env.DB.prepare('INSERT INTO player_prefs(user_id,prefs_json,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET prefs_json=excluded.prefs_json,updated_at=excluded.updated_at').bind(p.id,JSON.stringify(prefs),now()).run();return json(prefs);
 }
 }}
 if(path==='/api/v1/games'&&method==='GET'){
 await requirePlayer(req,env,d);
 const version=(await clubVersions(env)).catalogVersion;const headers={ETag:'"'+version+'"'};
 if(req.headers.get('If-None-Match')===headers.ETag)return new Response(null,{status:304,headers});
 const page=Math.max(1,Math.min(10000,Math.trunc(Number(url.searchParams.get('page'))||1))),pageSize=Math.max(1,Math.min(100,Math.trunc(Number(url.searchParams.get('pageSize'))||50)));
 const rows=await all(env,'SELECT game_json FROM game_catalog ORDER BY id LIMIT ? OFFSET ?',pageSize,(page-1)*pageSize),total=await one(env,'SELECT COUNT(*) AS n FROM game_catalog');return json({items:rows.map(r=>parse(r.game_json)),total:Number(total?.n??0),page,pageSize,catalogVersion:version},200,headers);
 }
 // The current private Agent generates/detects the four installed apps locally. No fictitious server-side executable paths.
 if(path==='/api/v1/apps'&&method==='GET')return privateFeatures(env)?homeDeviceApps(req,env):json({items:[]});
 if(gamePath){
 const row=await one(env,'SELECT game_json FROM game_catalog WHERE id=?',gamePath[1]);if(!row)return notFound();
 if(method==='GET'&&!gamePath[2]){await requirePlayer(req,env,d);return json(parse(row.game_json))}
 if(method==='POST'&&gamePath[2]==='launch-report'){const b=await readObject(req,8192),session=await one(env,'SELECT id FROM sessions WHERE id=? AND pc_id=? AND user_id=?',b.sessionId,d.id,b.userId);own(!!session);const safe=Object.fromEntries(['sessionId','userId','result','durationMs','launcher','antiCheat','phase','exitCode','playedSec'].filter(k=>b[k]!==undefined).map(k=>[k,b[k]]));await env.DB.prepare('INSERT INTO game_launch_reports(id,pc_id,user_id,game_id,at,report_json) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),d.id,b.userId,gamePath[1],now(),JSON.stringify(safe)).run();return noContent();}
 }
 return fail(405,'methodNotAllowed','Method not allowed');
}
