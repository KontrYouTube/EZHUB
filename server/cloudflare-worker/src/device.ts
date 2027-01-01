import type { Env } from './env';
import { privateFeatures, usageEnabled } from './env';
import type { Device } from './auth';
import { requireDevice, requireDeviceToken, requireSocketProof, requestBearerHash, slidePlayerToken } from './auth';
import { buildConfig, buildPolicies, clubVersions, recordTelemetryCall } from './club';
import { HttpError, json, readJson, requireMethod } from './http';
import { recordHomeUsage } from './home-usage';
import { SUBPROTOCOL, FRESH_MS, isUuid, liveEpoch, upgradeDeviceSocket, deliverCommand, recordAck } from './realtime';
import { asObject, ipv4, sanitizeNetwork, statusOf, etagMatches, commandPayload, sanitizeClubInventory, sanitizeAcSleepPolicy } from './device-wire';

export { liveEpoch };
const at=()=>new Date().toISOString();
const ago=(ms:number)=>new Date(Date.now()-ms).toISOString();
const after=(ms:number)=>new Date(Date.now()+ms).toISOString();
const COMMAND_WAIT=9_000;
const COMMAND_TTL=10_000;
const MAX_TELEMETRY_BYTES=1024*1024;
type PendingRow={id:string;kind:string;payload_json:string|null;issued_at:string;expires_at:string};

function deny(reason:string,message:string):never {throw new HttpError(403,'forbidden',message,{reason});}
function bad(field:string):never {throw new HttpError(400,'validation','Invalid field',{field,reason:'format'});}
function string(value:unknown,max:number,allowEmpty=false):string {
  if(typeof value!=='string'||value.length>max||(!allowEmpty&&!value.length))return bad('string');
  return value;
}
function safeJson(value:unknown,size:number):string|null {
  if(value===undefined||value===null)return null;
  const s=JSON.stringify(value);
  if(s.length>size)throw new HttpError(400,'validation','Metadata too large');
  return s;
}

function tagged(request:Request,tag:string,body:unknown):Response {
  const headers={ETag:tag,'cache-control':'private, no-cache'};
  if(etagMatches(request.headers.get('If-None-Match'),tag))return new Response(null,{status:304,headers});
  return json(body,200,headers);
}

async function heartbeat(request:Request,env:Env,device:Device):Promise<Response> {
  const data=asObject(await readJson(request,64_000));
  const now=at();
  const agentVersion=string(data.agentVersion,64);
  const shellVersion=string(data.shellVersion,64,true);
  const ip=string(data.ipAddress,15,true);
  if(ip&&!ipv4(ip))return bad('ipAddress');
  if(!Array.isArray(data.runningGames)||data.runningGames.length>512||typeof data.shellConnected!=='boolean')return bad('heartbeat');
  const active=await env.DB.prepare('SELECT id,private_admin FROM sessions WHERE pc_id=? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1')
    .bind(device.id).first<{id:string;private_admin:number}>();
  const reported=statusOf(data.status,Boolean(active),Boolean(device.approved),Boolean(device.maintenance));
  const network=sanitizeNetwork(data.network);
  // Keep original readiness limit; only separately whitelisted club fields enlarge this stored snapshot.
  safeJson(data.readiness,4096);
  const inventory=device.approved?sanitizeClubInventory(data.clubInventory):null;
  const power=device.approved?sanitizeAcSleepPolicy(data.acSleepPolicy):null;
  const offlineQueue=typeof data.offlineQueue==='number'&&Number.isSafeInteger(data.offlineQueue)&&data.offlineQueue>=0?Math.min(data.offlineQueue,1_000_000):null;
  const base=asObject(data.readiness);
  const readiness=safeJson({...base,clubInventory:inventory,acSleepPolicy:power,offlineQueue},32_768);
  // Persist only actual device ID from auth. Never assign device identity from addresses or a reported session.
  const result=await env.DB.batch([
    env.DB.prepare(`UPDATE devices SET agent_version=?, shell_version=?, ip_address=?, network=COALESCE(?,network),
      last_seen_at=? WHERE id=? AND deleted_at IS NULL AND credentials_version=?`)
      .bind(agentVersion,shellVersion,ip,network?JSON.stringify(network):null,now,device.id,device.credentials_version),
    env.DB.prepare(`INSERT INTO device_state(pc_id,status,session_id,shell_connected,readiness_json,last_heartbeat_at)
      SELECT id,?,?,?,?,? FROM devices WHERE id=? AND deleted_at IS NULL AND credentials_version=?
      ON CONFLICT(pc_id) DO UPDATE SET status=excluded.status,session_id=excluded.session_id,
      shell_connected=excluded.shell_connected,readiness_json=excluded.readiness_json,last_heartbeat_at=excluded.last_heartbeat_at`)
      .bind(reported,active?.id??null,data.shellConnected?1:0,readiness,now,device.id,device.credentials_version),
  ]);
  if(Number(result[0]?.meta.changes??0)!==1)deny('deviceRevoked','Device no longer enrolled');
  if(usageEnabled(env)){try{await recordHomeUsage(env,device,active,data,now)}catch{console.warn('Home usage sample could not be recorded')}}
  const token=await slidePlayerToken(request,env,device);
  const versions=await clubVersions(env);
  const pending=await env.DB.prepare(`SELECT count(*) AS n FROM device_commands c JOIN device_state s ON s.pc_id=c.pc_id
    WHERE c.pc_id=? AND c.connection_epoch=s.connection_epoch AND c.acked_at IS NULL AND c.expires_at>?
      AND s.connection_expires_at>?`).bind(device.id,now,now).first<{n:number}>();
  // Bound transient command log. Explicit admin audit records are held separately and untouched.
  await env.DB.prepare('DELETE FROM device_commands WHERE pc_id=? AND expires_at<?').bind(device.id,ago(86_400_000)).run();
  return json({serverTime:now,pcStatus:reported,policyVersion:versions.policyVersion,configVersion:versions.configVersion,
    catalogVersion:versions.catalogVersion,pendingCommands:pending?.n??0,stateless:false,
    ...(token?{playerToken:token}:{})});
}

function cleanMetric(value:unknown):Record<string,unknown>|null {
  const data=asObject(value);
  if(typeof data.at!=='string'||!Number.isFinite(Date.parse(data.at))||data.at.length>64)return null;
  const sample:Record<string,unknown>={at:data.at};
  for(const k of ['cpuPct','gpuPct','ramUsedMb','fps','uptimeSec']) {
    const n=data[k];
    if(typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<1e12)sample[k]=n;
  }
  for(const key of ['temps','netMbps']) {
    const x=asObject(data[key]);
    const y:Record<string,number>={};
    for(const k of (key==='temps'?['cpu','gpu']:['up','down'])) {
      const n=x[k];
      if(typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<1e8)y[k]=n;
    }
    if(Object.keys(y).length)sample[key]=y;
  }
  return sample;
}
async function telemetry(request:Request,env:Env,device:Device):Promise<Response> {
  const data=asObject(await readJson(request,MAX_TELEMETRY_BYTES));
  if(!Array.isArray(data.samples)||data.samples.length>120||!Array.isArray(data.events)||data.events.length>1024)return bad('telemetry');
  const now=at();
  // Only latest metrics, sampled at most 1/min per PC, to minimize storage and D1 free-tier row writes.
  // Raw log tails and arbitrary diagnostic payloads stay on the local PC.
  const last=cleanMetric(data.samples.at(-1));
  if(last)await env.DB.prepare(`INSERT INTO device_state(pc_id,last_metrics_json,last_metrics_at)
      SELECT id,?,? FROM devices WHERE id=? AND deleted_at IS NULL AND credentials_version=?
      ON CONFLICT(pc_id) DO UPDATE SET last_metrics_json=excluded.last_metrics_json,last_metrics_at=excluded.last_metrics_at
      WHERE device_state.last_metrics_at IS NULL OR device_state.last_metrics_at<?`)
    .bind(JSON.stringify(last),now,device.id,device.credentials_version,ago(60_000)).run();
  const hardware=asObject(data.hardware);
  if(Object.keys(hardware).length){
    const selected:Record<string,unknown>={};
    for(const k of ['cpu','gpu','ramMb','disks','monitors','network','os','peripherals'])if(hardware[k]!==undefined)selected[k]=hardware[k];
    const encoded=safeJson(selected,64_000);
    if(encoded)await env.DB.prepare('UPDATE devices SET hardware=? WHERE id=? AND deleted_at IS NULL AND credentials_version=? AND hardware<>?')
      .bind(encoded,device.id,device.credentials_version,encoded).run();
  }
  // Call tickets are deduplicated by the club's support handler. Limits prevent a large stale backlog
  // from consuming unlimited D1 writes while still letting ordinary offline calls be delivered.
  const calls=data.events.filter(item=>asObject(item).kind==='callAdmin');
  if(calls.length>32)throw new HttpError(400,'validation','Too many offline support calls');
  for(const event of calls)await recordTelemetryCall(env,device,event);
  return new Response(null,{status:204});
}

async function pendingCommands(env:Env,device:Device):Promise<Response>{
  const now=at();
  const result=await env.DB.prepare(`SELECT c.id,c.kind,c.payload_json,c.issued_at,c.expires_at
    FROM device_commands c JOIN device_state s ON s.pc_id=c.pc_id JOIN devices d ON d.id=c.pc_id
    WHERE c.pc_id=? AND d.approved=1 AND d.deleted_at IS NULL AND d.credentials_version=?
      AND c.connection_epoch=s.connection_epoch AND s.connection_expires_at>?
      AND c.acked_at IS NULL AND c.expires_at>?
    ORDER BY c.issued_at,c.id LIMIT 32`).bind(device.id,device.credentials_version,now,now).all<PendingRow>();
  return json({items:(result.results??[]).map(c=>({id:c.id,ts:c.issued_at,name:c.kind,
    payload:c.payload_json?JSON.parse(c.payload_json):null,issuedBy:'admin',expiresAt:c.expires_at}))});
}

export async function sendAdminCommand(env:Env,device:{id:string;approved:number|boolean},kind:string,text?:string,level?:string)
:Promise<{ack:{ok:boolean;error?:{code:string;message:string};result?:unknown};commandId?:string}>{
  if(!isUuid(device.id)||!device.approved)deny('deviceNotApproved','Device is not approved');
  const id=crypto.randomUUID();
  let payload:unknown;
  try{payload=commandPayload(kind,text,level,id);}catch{return bad('kind');}
  const epoch=await liveEpoch(env,device.id);
  if(!epoch)throw new HttpError(409,'conflict','Device is offline',{reason:'offline'});
  const created=at(),expires=after(COMMAND_TTL);
  const inserted=await env.DB.prepare(`INSERT INTO device_commands(id,pc_id,connection_epoch,kind,payload_json,issued_at,expires_at)
    SELECT ?,s.pc_id,s.connection_epoch,?,?,?,? FROM device_state s JOIN devices d ON d.id=s.pc_id
    WHERE s.pc_id=? AND s.connection_epoch=? AND s.connection_expires_at>? AND s.last_heartbeat_at>?
      AND s.connection_credentials_version=d.credentials_version AND d.approved=1 AND d.deleted_at IS NULL`)
    .bind(id,kind,JSON.stringify(payload),created,expires,device.id,epoch,created,ago(FRESH_MS)).run();
  if(Number(inserted.meta.changes??0)!==1)throw new HttpError(409,'conflict','Device is offline',{reason:'offline'});
  // One short-lived command tied to the authenticated current socket: never execute a queued power action
  // after reconnect. The agent deduplicates command IDs delivered by both HTTP and WebSocket.
  const delivered=await deliverCommand(env,device.id,id,epoch);
  const deadline=Date.now()+COMMAND_WAIT;
  while(delivered&&Date.now()<deadline){
    const row=await env.DB.prepare('SELECT ack_json FROM device_commands WHERE id=? AND pc_id=? AND connection_epoch=?')
      .bind(id,device.id,epoch).first<{ack_json:string|null}>();
    if(row?.ack_json)return {ack:JSON.parse(row.ack_json),commandId:id};
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  await env.DB.prepare('UPDATE device_commands SET expires_at=? WHERE id=? AND pc_id=? AND connection_epoch=? AND acked_at IS NULL')
    .bind(at(),id,device.id,epoch).run();
  // The command may have executed but the network lost its acknowledgement. Never falsely show success.
  return {ack:{ok:false,error:{code:delivered?'timeout':'unavailable',message:'Device did not confirm the command'}},commandId:id};
}

async function websocket(request:Request,env:Env):Promise<Response> {
  requireMethod(request,'GET');
  if(request.headers.get('Upgrade')?.toLowerCase()!=='websocket')throw new HttpError(426,'validation','WebSocket required');
  const protocols=(request.headers.get('Sec-WebSocket-Protocol')??'').split(',').map(s=>s.trim());
  if(!protocols.includes(SUBPROTOCOL))throw new HttpError(426,'validation','clubshell.v1 required');
  const url=new URL(request.url);
  const bearer=/^Bearer (\S+)$/i.exec(request.headers.get('Authorization')??'')?.[1];
  // Access tokens must never travel in URLs (which can leak in request/proxy logs).
  if(url.searchParams.has('token')||!bearer)throw new HttpError(401,'unauthorized','Authentication failed',{reason:'agentToken'});
  const device=await requireDeviceToken(bearer,env);
  if(!device.token_expires_at)throw new HttpError(401,'unauthorized','Authentication failed',{reason:'agentToken'});
  const proofAttempt=request.headers.has('X-Timestamp')||request.headers.has('X-Signature')||url.searchParams.has('nonce');
  if(proofAttempt){
    // One random nonce and one optional explicitly negotiated feature, both inside the signed target.
    // A partial or invalid proof is never silently downgraded to legacy authorization.
    if(!/^\?nonce=[0-9a-f]{32}(?:&supportChat=1)?$/.test(url.search))throw new HttpError(401,'unauthorized','Authentication failed',{reason:'signature'});
    await requireSocketProof(request,device,env);
  }else if(device.ws_proof_required)throw new HttpError(401,'unauthorized','Authentication failed',{reason:'signature'});
  const supportChat=proofAttempt&&privateFeatures(env)&&url.searchParams.get('supportChat')==='1';
  const tokenHash=supportChat ? await requestBearerHash(request) : undefined;
  return upgradeDeviceSocket(env,{id:device.id,credentials_version:device.credentials_version,token_expires_at:device.token_expires_at},
    proofAttempt,tokenHash);
}

export async function handleDevice(request:Request,env:Env):Promise<Response|null>{
  const path=new URL(request.url).pathname;
  if(path==='/ws/agent')return websocket(request,env);
  const m=/^\/api\/v1\/agents\/([^/]+)\/(heartbeat|telemetry|config|policies|commands|commands\/([^/]+)\/ack)$/.exec(path);
  if(!m)return null; // Registration/refresh/auth and the other API surfaces are handled by their own router.
  const [,pcId,operation,commandId]=m;
  if(!isUuid(pcId))return bad('pcId');
  const isGet=operation==='config'||operation==='policies'||operation==='commands';
  requireMethod(request,isGet?'GET':'POST');
  const device=await requireDevice(request,env);
  if(device.id.toLowerCase()!==pcId.toLowerCase())deny('pcMismatch','PC does not match agent token');
  switch(operation){
    case 'heartbeat':return heartbeat(request,env,device);
    case 'telemetry':return telemetry(request,env,device);
    case 'config':{
      const config=await buildConfig(device,env);
      return tagged(request,'"c'+String(asObject(config).version??0)+'"',config);
    }
    case 'policies':{
      const policy=await buildPolicies(device,env);
      return tagged(request,'"p'+String(asObject(policy).version??0)+'"',policy);
    }
    case 'commands':return pendingCommands(env,device);
    default:{
      if(!isUuid(commandId))return bad('commandId');
      const epoch=await liveEpoch(env,device.id);
      const ack=await readJson(request,16_384);
      if(!epoch||!(await recordAck(env,device.id,epoch,commandId,ack)))throw new HttpError(404,'notFound','Command not found');
      return new Response(null,{status:204});
    }
  }
}
