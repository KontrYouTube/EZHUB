import { consoleSessionCutoffs } from './console-session';
import type { Env } from './env';
import { applicationLogin, flexibleAccounts } from './env';
import { HttpError, json, readJson, requireMethod } from './http';
import { requireDevice, requirePlayer, requireOperator, verifyPrivateAdmin } from './auth';
import { liveEpoch } from './realtime';
import { DownloadStore, isPending, publicRow } from './downloads-store';
import type { AdminBinding, DownloadInput, DownloadRow, PlayerBinding, ResultStatus } from './downloads-store';

const PLAYER_ROUTE = '/api/v1/downloads/requests';
const ADMIN_ROUTE = '/api/v1/admin/download-requests';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function invalid(field:string,reason:string):never {
  throw new HttpError(400,'validation','Invalid '+field,{field,reason});
}
function conflict(reason:string,message:string):never {throw new HttpError(409,'conflict',message,{reason});}
function notFound():never {throw new HttpError(404,'notFound','Download request not found');}
const now=()=>new Date().toISOString();
// The private production edition uses only the per-PC download policy. Do not erase historical
// individual requests, but do not authorize, poll or consume any one-off capability.
const individualDisabled=(env:Env)=>env.MODE==='production'&&env.PRIVATE_FEATURES==='1';
function individualRemoved():never{throw new HttpError(403,'forbidden','Individual download requests are disabled; use PC download policy',{reason:'individualDownloadsDisabled'});}


function guid(value:unknown,field:string):string {
  if(typeof value!=='string' || !GUID.test(value) || value.toLowerCase()==='00000000-0000-0000-0000-000000000000')return invalid(field,'format');
  return value.toLowerCase();
}
function fingerprint(value:unknown):string {
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/i.test(value))return invalid('fingerprint','format');
  return value.toLowerCase();
}
function name(value:unknown):string {
  if(typeof value!=='string'||value.length<1||value.length>120||value.trim()!==value||
      /[<>:"/\\|?*\x00-\x1f\x7f]/u.test(value)||value.startsWith('.')||value.endsWith('.')||
      /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\.|$)/i.test(value))
    return invalid('fileName','format');
  return value;
}
function hostname(value:unknown):string {
  if(typeof value!=='string'||value.length<1||value.length>253||value.trim()!==value||
      !/^[a-z0-9.-]+$/i.test(value))return invalid('domain','hostname');
  const host=value.toLowerCase().replace(/\.$/,'');
  const labels=host.split('.');
  if(labels.some(l=>!l.length||l.length>63||l.startsWith('-')||l.endsWith('-')))return invalid('domain','hostname');
  return host;
}
function size(value:unknown,field:string):number|null {
  if(value===undefined||value===null)return null;
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)return invalid(field,'range');
  return value;
}
function ipv4(value:unknown,tailscale:boolean):string|null {
  if(value==null)return null;
  const field=tailscale?'tailscaleIpv4':'lanIpv4';
  if(typeof value!=='string'||!/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value))return invalid(field,'ipv4');
  const octets=value.split('.').map(Number);
  if(octets.some(n=>n>255)||octets[0]===127||value==='0.0.0.0')return invalid(field,'ipv4');
  if(tailscale&&(octets[0]!==100||octets[1]!<64||octets[1]!>=128))return invalid(field,'tailscaleRange');
  return value;
}
async function body(req:Request,allowed:string[],required:string[]=[]):Promise<Record<string,unknown>> {
  const r=await readJson<unknown>(req,8192);
  if(!r||typeof r!=='object'||Array.isArray(r))return invalid('body','schema');
  const o=r as Record<string,unknown>;
  if(Object.keys(o).some(k=>!allowed.includes(k))||required.some(k=>!(k in o)))return invalid('body','schema');
  return o;
}
const matchRoute=(path:string,base:string):{id:string|null;action:string|null}|null=>{
  if(path===base)return {id:null,action:null};
  if(!path.startsWith(base+'/'))return null;
  const parts=path.slice(base.length+1).split('/');
  if(parts.length>2||!parts[0]||!GUID.test(parts[0]))return null;
  return {id:parts[0].toLowerCase(),action:parts[1]??null};
};
const binding=(device:{id:string;credentials_version:number},player:{id:string;session_id:string;token_hash:string;auth_version:number}):PlayerBinding=>({
  pcId:device.id,userId:player.id,sessionId:player.session_id,token:player.token_hash,version:device.credentials_version,authVersion:player.auth_version,
});
function ownership(row:DownloadRow|null,player:PlayerBinding):DownloadRow {
  if(!row||row.pc_id!==player.pcId||row.user_id!==player.userId)return notFound();
  return row;
}
const matches=(row:DownloadRow,p:PlayerBinding)=>row.pc_id===p.pcId&&row.user_id===p.userId&&row.session_id===p.sessionId&&
  row.login_token_hash===p.token&&row.credential_version===p.version&&row.auth_version===p.authVersion;
async function epoch(env:Env,id:string):Promise<string|null> {
  try{return await liveEpoch(env,id);}
  catch{return null;}
}
async function bearerHash(req:Request):Promise<string> {
  const token=req.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if(!token)throw new HttpError(401,'unauthorized','Administrator authentication required');
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
  return Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
}

async function playerRoute(req:Request,env:Env,route:{id:string|null;action:string|null}):Promise<Response> {
  if(env.SURFACE!=='device')return notFound();
  const device=await requireDevice(req,env);
  const player=await requirePlayer(req,env,device);
  // A prior consumed transfer may still report its terminal result for audit, but it can never
  // create or claim another permission. Existing pending/approved rows remain untouched.
  if(individualDisabled(env)&&!(route.id&&route.action==='result'&&req.method==='POST'))return individualRemoved();
  const p=binding(device,player);
  const store=new DownloadStore(env.DB,flexibleAccounts(env));
  if(!route.id) {
    requireMethod(req,'POST');
    const v=await body(req,['requestId','sessionId','fingerprint','fileName','sizeBytes','domain','lanIpv4','tailscaleIpv4'],
      ['requestId','sessionId','fingerprint','fileName','domain']);
    const session=guid(v.sessionId,'sessionId');
    if(session!==p.sessionId)return conflict('session','An active private player session is required');
    const file=name(v.fileName);
    const extension=(file.includes('.')?file.slice(file.lastIndexOf('.')+1):'').toLowerCase();
    if(extension.length>32)return invalid('fileName','extension');
    const current=await epoch(env,p.pcId);
    if(!current)return conflict('offline','Live PC connection required');
    const t=now();
    const input:DownloadInput={
      id:guid(v.requestId,'requestId'),pc_id:p.pcId,pc_name:device.machine_name,pc_number:device.number,
      user_id:p.userId,username:player.username,session_id:session,login_token_hash:p.token,connection_epoch:current,
      credential_version:p.version,auth_version:p.authVersion,fingerprint:fingerprint(v.fingerprint),file_name:file,
      extension,size_bytes:size(v.sizeBytes,'sizeBytes'),domain:hostname(v.domain),
      lan_ipv4:ipv4(v.lanIpv4,false),tailscale_ipv4:ipv4(v.tailscaleIpv4,true)
    };
    const row=await store.create(input,t);
    if(!row){
      if(await store.rateLimited(input,t))throw new HttpError(429,'rateLimited','Too many download requests',{retryAfterSec:60});
      if(await store.get(input.id))return conflict('duplicate','Request identifier already used');
      return conflict('session','The player session or live connection changed; request again');
    }
    // A connection may disappear after the create commits; reconciliation will deny all subsequent decisions/consume.
    return json(publicRow(row),201);
  }
  let row=ownership(await store.get(route.id),p);
  const action=route.action;
  if(action===null){
    requireMethod(req,'GET');
    if(isPending(row))row=await store.reconcile(row,await epoch(env,p.pcId),now());
    return json(publicRow(row));
  }
  requireMethod(req,'POST');
  if(action==='result'){
    const input=await body(req,['status','bytes'],['status']);
    if(input.status!=='completed'&&input.status!=='failed'&&input.status!=='cancelled')return invalid('status','enum');
    const current=await epoch(env,p.pcId);
    const changed=await store.result(row,input.status as ResultStatus,size(input.bytes,'bytes'),p,current,now());
    if(!changed)return conflict('resultUnavailable','No consumed transfer for this live player connection or result already reported');
    return json(publicRow(changed));
  }
  let current=await epoch(env,p.pcId);
  row=await store.reconcile(row,current,now());
  if(action==='cancel'){
    if(!isPending(row))return json(publicRow(row));
    const changed=await store.cancel(row,p,current,now());
    return json(publicRow(changed??await store.reconcile(row,await epoch(env,p.pcId),now())));
  }
  if(action==='consume'){
    const input=await body(req,['fingerprint'],['fingerprint']);
    const changed=await store.consume(row,fingerprint(input.fingerprint),p,current,now());
    if(!changed){
      await store.reconcile(row,await epoch(env,p.pcId),now());
      return conflict('notApproved','This exact file has no unused approval');
    }
    // Never give a successful claim to a disconnected/replaced socket, even if the DB mutation won just before close.
    if(await epoch(env,p.pcId)!==changed.connection_epoch)return conflict('offline','Connection changed before authorization was returned');
    return json(publicRow(changed));
  }
  if(action==='local-approve'){
    if(row.status!=='pending'||!matches(row,p))return conflict('closed','Request is no longer pending');
    const input=await body(req,['username','password'],['username','password']);
    if(typeof input.username!=='string'||typeof input.password!=='string')return invalid('username','format');
    const verified=await verifyPrivateAdmin(req,env,input.username,input.password);
    current=await epoch(env,p.pcId);
    row=await store.reconcile(row,current,now());
    const changed=await store.decide(row,'approved',{id:verified.id,authVersion:verified.auth_version},current,now(),p);
    if(!changed)return conflict('closed','Request is no longer pending');
    return json(publicRow(changed));
  }
  return notFound();
}

async function adminRoute(req:Request,env:Env,route:{id:string|null;action:string|null}):Promise<Response>{
  if(env.SURFACE!=='admin')return notFound();
  const user=await requireOperator(req,env);
  if(individualDisabled(env)){
    // Empty legacy poll keeps older administrative clients usable while their individual-request UI
    // is removed. Historical events are still available through the audit journal.
    if(route.id===null&&req.method==='GET')return json({items:[]});
    return individualRemoved();
  }
  const store=new DownloadStore(env.DB,flexibleAccounts(env));
  if(route.id===null){
    requireMethod(req,'GET');
    const items=await store.list();
    // Five players; ask each live socket at most once for the current epoch, then reconcile active rows only.
    const epochs = new Map<string,Promise<string|null>>();
    const reconciled = await Promise.all(items.map(async row=>{
      if(!isPending(row))return row;
      let query=epochs.get(row.pc_id);
      if(!query){query=epoch(env,row.pc_id);epochs.set(row.pc_id,query);}
      return store.reconcile(row,await query,now());
    }));
    return json({items:reconciled.map(publicRow)});
  }
  requireMethod(req,'POST');
  if(route.action!=='approve'&&route.action!=='deny')return notFound();
  const r=await store.get(route.id); if(!r)return notFound();
  const current=await epoch(env,r.pc_id);
  const row=await store.reconcile(r,current,now());
  const admin:AdminBinding={id:user.id,authVersion:user.auth_version,token:await bearerHash(req),cashier:user.role==='cashier',strict:applicationLogin(env),cutoffs:consoleSessionCutoffs(/^Bearer (\S+)$/i.exec(req.headers.get('Authorization')??'')?.[1]??'',applicationLogin(env),user.role==='cashier')};
  const changed=await store.decide(row,route.action==='approve'?'approved':'denied',admin,current,now());
  if(!changed)return conflict('closed','Request is no longer pending or administrator login changed');
  return json(publicRow(changed));
}

/** Router entry point; authorization helpers and D1 guards both enforce the device/player/admin boundary. */
export async function handleDownloads(req:Request,env:Env):Promise<Response|null>{
  const path=new URL(req.url).pathname;
  const player=matchRoute(path,PLAYER_ROUTE);
  if(player)return playerRoute(req,env,player);
  const admin=matchRoute(path,ADMIN_ROUTE);
  if(admin)return adminRoute(req,env,admin);
  return null;
}
