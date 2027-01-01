import { consoleSessionCutoffs } from './console-session';
import type { Env } from './env';
import { applicationLogin, cashiersEnabled, privateFeatures, flexibleAccounts } from './env';
import { DurableObject } from 'cloudflare:workers';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 as nobleSha256 } from '@noble/hashes/sha256';
import { HttpError, json, readJson, readSignedBody } from './http';
import { buildConfig, pcDto, sessionDto, userDto } from './club';
import { sendPush, closeDeviceSocket } from './realtime';

export interface Device {
  id: string; hwid: string; machine_name: string; number: number; approved: number;
  deleted_at: string|null; signing_secret: string|null; credentials_version: number; ip_address: string;
  mac_address: string; agent_version: string; hardware: string; last_seen_at: string|null;
  network: string|null; shell_version: string; maintenance: number; token_expires_at?: string; ws_proof_required: number;
}
export interface User {
  id: string; username: string; password_hash: string|null; role: 'member'|'admin';
  banned: number; deleted_at: string|null; archived_username?:string|null; display_name: string; auth_version: number; created_at: string;
}
export type Cashier = Omit<User,'role'> & {role:'cashier';login_name?:string|null};
type CashierRow=Omit<Cashier,'role'>;
const cashierPrincipal=(c:CashierRow):Cashier=>({...c,username:c.login_name??c.username,role:'cashier'});
export type ConsolePrincipal = User | Cashier;
export interface Player extends User { session_id: string; pc_id: string; token_hash: string }
export interface Session { id: string; pc_id: string; user_id: string; started_at: string; ended_at: string|null; end_reason: string|null; private_admin: number }
const names = ['ez1','ez2','ez3','ez4','ez5','admin'] as const;
const enc = new TextEncoder();
const now = () => new Date().toISOString();
const after = (ms: number) => new Date(Date.now()+ms).toISOString();
const hour = 3600000, day = 24*hour;
const fail = (status:number, code:string, message:string, details?:unknown): never => { throw new HttpError(status,code,message,details); };
const denied = (reason:string, message='Forbidden') => fail(403,'forbidden',message,{reason});
const unauthorized = (reason:string, problem?:string): never => fail(401,'unauthorized','Authentication failed',{reason,...(problem ? {problem} : {})});
function text(x:unknown,max=256): string {
  if(typeof x!=='string'||!x||x.length>max) return fail(400,'validation','Invalid required field');
  return x;
}
function norm(x:unknown) { return typeof x==='string'?x.trim().toLowerCase().slice(0,64):''; }
function hex(b:ArrayBuffer|Uint8Array):string { return [...new Uint8Array(b instanceof ArrayBuffer?b:b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength) as ArrayBuffer)].map(x=>x.toString(16).padStart(2,'0')).join(''); }
function base64(x:Uint8Array):string { return btoa(String.fromCharCode(...x)); }
function unbase64(x:string):Uint8Array { return Uint8Array.from(atob(x),c=>c.charCodeAt(0)); }
function url64(x:Uint8Array):string { return base64(x).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_'); }
function unurl64(x:string):Uint8Array { return unbase64(x.replace(/-/g,'+').replace(/_/g,'/')); }
const random = (n=32) => crypto.getRandomValues(new Uint8Array(n));
const opaque = (prefix='') => prefix+url64(random());
export async function sha256(s:string|ArrayBuffer):Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256',typeof s==='string'?enc.encode(s):s));
}
function equal(a:string,b:string):boolean { let d=a.length^b.length; for(let i=0;i<Math.max(a.length,b.length);i++) d|=(a.charCodeAt(i)||0)^(b.charCodeAt(i)||0); return d===0; }
function bearer(req:Request):string { return /^Bearer (\S+)$/i.exec(req.headers.get('Authorization')??'')?.[1]??''; }
export async function requestBearerHash(req:Request):Promise<string> { return sha256(bearer(req)); }
const dummy='pbkdf2$210000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
export async function verifyPassword(hash:string|null,password:string):Promise<boolean>{
  const parts=(hash??dummy).split('$');
  if(parts.length!==4||parts[0]!=='pbkdf2'||!/^\d+$/.test(parts[1]!)) return false;
  const iterations=Number(parts[1]!);
  if(iterations<210000||iterations>10000000) return false;
  try{
    const salt=unbase64(parts[2]!), expected=unbase64(parts[3]!);
    if(salt.length!==16||expected.length!==32) return false;
    // Hosted Workers cap native PBKDF2 at 100000 iterations. The reviewed library preserves exact legacy derivation; the isolated DO provides CPU budget.
    const actual=pbkdf2(nobleSha256,enc.encode(password),salt,{c:iterations,dkLen:32});
    return hash!==null&&equal(hex(actual),hex(expected));
  }catch(e){ throw e; }
}
export async function hashPassword(password:string):Promise<string>{
  const salt=random(16),h=pbkdf2(nobleSha256,enc.encode(password),salt,{c:210000,dkLen:32});
  return 'pbkdf2$210000$'+base64(salt)+'$'+base64(new Uint8Array(h));
}
/** Internal-only crypto service. No public route delegates arbitrary requests to this binding. */
export class AuthCrypto extends DurableObject<Env> {
  async fetch(req:Request):Promise<Response>{
    if(req.method!=='POST')return new Response(null,{status:405});
    const body=await readJson<Record<string,unknown>>(req,16384);
    const password=text(body.password,128);
    try {
    if(new URL(req.url).pathname==='/verify'){
      const hash=typeof body.hash==='string'?text(body.hash,1024):null;
      return json({verified:await verifyPassword(hash,password)});
    }
    if(new URL(req.url).pathname==='/hash')return json({hash:await hashPassword(password)});
    return new Response(null,{status:404});
    } catch(e) { console.error('AuthCrypto failed', { class: classifyCryptoError(e) }); return json({error:'cryptoUnavailable',kind:classifyCryptoError(e)},503); }
  }
}
function classifyCryptoError(error:unknown):string {
  const msg=error instanceof Error?error.message.toLowerCase():'';
  if(/cpu|resource limit|exceeded/.test(msg))return 'cpuOrResourceLimit';
  if(/iteration|pbkdf2|derivebits|crypto|not supported/.test(msg))return 'cryptoUnsupported';
  if(/durable object|object stub|object class|fetch handler|not implemented/.test(msg))return 'durableObject';
  if(/not found|does not exist|no such/.test(msg))return 'notFound';
  if(/overload|disconnected|network/.test(msg))return 'transport';
  return error instanceof Error?error.name:'unknown';
}
async function runPassword(env:Env,hash:string|null,password:string):Promise<boolean>{
  if(!env.AUTH_CRYPTO){
    if(env.MODE==='production')throw new HttpError(503,'unavailable','Authentication crypto service unavailable');
    return verifyPassword(hash,password);
  }
  const stub=env.AUTH_CRYPTO.get(env.AUTH_CRYPTO.idFromName('private-auth'));
  let r:Response;try { r=await stub.fetch(new Request('https://auth-crypto.internal/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hash,password})})); } catch(e) { console.error('AuthCrypto RPC failed',{class:classifyCryptoError(e)}); throw new HttpError(503,'unavailable','Authentication crypto service unavailable',{kind:classifyCryptoError(e)}); }
  if(!r.ok){let kind='unknown';try{const body=await r.json<{kind?:string}>(); if(['cpuOrResourceLimit','cryptoUnsupported','durableObject','transport','notFound','Error','HttpError','OperationError','NotSupportedError','TypeError','InvalidCharacterError','DOMException'].includes(body.kind??''))kind=body.kind!;}catch{};console.error('AuthCrypto response failed',{status:r.status,kind});throw new HttpError(503,'unavailable','Authentication crypto service unavailable',{kind,status:r.status});}
  return (await r.json<{verified:boolean}>()).verified===true;
}
async function encodePassword(env:Env,password:string):Promise<string>{
  if(!env.AUTH_CRYPTO){
    if(env.MODE==='production')throw new HttpError(503,'unavailable','Authentication crypto service unavailable');
    return hashPassword(password);
  }
  const stub=env.AUTH_CRYPTO.get(env.AUTH_CRYPTO.idFromName('private-auth'));
  let r:Response;try { r=await stub.fetch(new Request('https://auth-crypto.internal/hash',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password})})); } catch(e) { console.error('AuthCrypto RPC failed',{class:classifyCryptoError(e)}); throw new HttpError(503,'unavailable','Authentication crypto service unavailable',{kind:classifyCryptoError(e)}); }
  if(!r.ok){let kind='unknown';try{const body=await r.json<{kind?:string}>(); if(['cpuOrResourceLimit','cryptoUnsupported','durableObject','transport','notFound','Error','HttpError','OperationError','NotSupportedError','TypeError','InvalidCharacterError','DOMException'].includes(body.kind??''))kind=body.kind!;}catch{};console.error('AuthCrypto response failed',{status:r.status,kind});throw new HttpError(503,'unavailable','Authentication crypto service unavailable',{kind,status:r.status});}
  return (await r.json<{hash:string}>()).hash;
}
function fixtureName(name:string):boolean{return /^[a-z0-9][a-z0-9_.-]{2,31}$/.test(name);}
function allowed(user:User|null,env:Env):user is User {
  if(!user||user.deleted_at||user.banned)return false;
  if(flexibleAccounts(env))return fixtureName(user.username)&&['member','admin'].includes(user.role)&&(user.username!=='admin'||user.role==='admin');
  return names.includes(user.username as typeof names[number])&&user.role===(user.username==='admin'?'admin':'member');
}
async function attempt(req:Request,env:Env,scope:string):Promise<void>{
  if(env.AUTH && !(await env.AUTH.limit({key:scope})).success) fail(429,'rateLimited','Too many authentication requests');
  const t=Date.now();
  const row=await env.DB.prepare(
    'INSERT INTO auth_attempts(scope,window_at,attempts) VALUES (?, ?,1) ON CONFLICT(scope) DO UPDATE SET attempts=CASE WHEN window_at<=? THEN 1 ELSE attempts+1 END,window_at=CASE WHEN window_at<=? THEN excluded.window_at ELSE window_at END WHERE attempts<5 OR window_at<=? RETURNING attempts'
  ).bind(scope,t,t-900000,t-900000,t-900000).first<{attempts:number}>();
  if(!row) fail(401,'unauthorized','Authentication failed',{reason:'badCredentials',attemptsLeft:0});
}
async function success(env:Env,scope:string){ await env.DB.prepare('DELETE FROM auth_attempts WHERE scope=?').bind(scope).run(); }
async function credentials(req:Request,env:Env,username:unknown,password:unknown,webScope?:string,accountScope?:string):Promise<User>{
  const name=norm(username),pass=text(password,128);
  const user=await env.DB.prepare('SELECT * FROM users WHERE username=? AND deleted_at IS NULL').bind(name).first<User>();
  // Unknown usernames share one bucket; never create arbitrary rate-limit keys.
  const scope=webScope??('password:'+((flexibleAccounts(env)?!!user&&fixtureName(name):names.includes(name as typeof names[number]))?name:'unknown'));
  await attempt(req,env,scope);
  if(accountScope)await attempt(req,env,accountScope);
  if(!await runPassword(env,user?.password_hash??null,pass) || !allowed(user,env)) return unauthorized('badCredentials');
  // An account changed while the password derivation ran must not yield stale credentials.
  const fresh=await env.DB.prepare('SELECT * FROM users WHERE id=? AND auth_version=? AND password_hash=?').bind(user.id,user.auth_version,user.password_hash).first<User>();
  if(!allowed(fresh,env)) return unauthorized('badCredentials');
  await success(env,scope);if(accountScope)await success(env,accountScope); return fresh;
}
export async function verifyPrivateAdmin(req:Request,env:Env,username:unknown,password:unknown,webScope?:string,accountScope?:string):Promise<User>{
  if(norm(username)!=='admin'){
    if(!flexibleAccounts(env))return denied('adminOnly');
    const candidate=await env.DB.prepare('SELECT role FROM users WHERE username=? AND deleted_at IS NULL').bind(norm(username)).first<{role:string}>();
    if(candidate?.role!=='admin')return denied('adminOnly');
  }
  const user=await credentials(req,env,username,password,webScope,accountScope);
  if(user.role!=='admin') return denied('adminOnly');
  return user;
}
function pem(x:string):Uint8Array { return unbase64(x.replace(/-----[^-]+-----/g,'').replace(/\s/g,'')); }
async function rsa(env:Env,privateKey:boolean):Promise<CryptoKey>{
  const k=await crypto.subtle.importKey(privateKey?'pkcs8':'spki',pem(privateKey?env.JWT_PRIVATE_KEY:env.JWT_PUBLIC_KEY),
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,privateKey?['sign']:['verify']);
  if((k.algorithm as {modulusLength:number}).modulusLength<3072) throw new HttpError(503,'unavailable','Signing key unavailable');
  return k;
}
async function access(env:Env,device:Device){
  const iat=Math.floor(Date.now()/1000),exp=iat+3600;
  const header=url64(enc.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
  const claims=url64(enc.encode(JSON.stringify({iss:'clubshell-server',aud:'club-agent',sub:device.id,club:env.CLUB_ID,hwid:device.hwid,role:'agent',cv:device.credentials_version,jti:crypto.randomUUID(),iat,nbf:iat,exp})));
  const payload=header+'.'+claims;
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',await rsa(env,true),enc.encode(payload));
  return {accessToken:payload+'.'+url64(new Uint8Array(sig)),expiresAt:new Date(exp*1000).toISOString()};
}
export async function requireDeviceToken(token:string,env:Env):Promise<Device>{
  if(!token) return unauthorized('missing');
  if(token.length>8192) return unauthorized('invalid');
  const [h,p,s,...rest]=token.split('.');
  if(!h||!p||!s||rest.length) return unauthorized('invalid');
  let claims:any;
  try{
    const head=JSON.parse(new TextDecoder().decode(unurl64(h)));
    if(head.alg!=='RS256'||!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',await rsa(env,false),unurl64(s),enc.encode(h+'.'+p))) return unauthorized('invalid');
    claims=JSON.parse(new TextDecoder().decode(unurl64(p)));
  } catch {return unauthorized('invalid');}
  if(claims.iss!=='clubshell-server'||claims.aud!=='club-agent'||claims.club!==env.CLUB_ID||claims.role!=='agent'||!Number.isInteger(claims.cv)||!Number.isInteger(claims.exp)||!Number.isInteger(claims.nbf)) return unauthorized('invalid');
  const t=Date.now()/1000;
  if(claims.exp<t-30||claims.nbf>t+30) return unauthorized('expired');
  const device=await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(claims.sub).first<Device>();
  if(!device||device.deleted_at||!device.approved||!device.signing_secret||device.credentials_version!==claims.cv||device.hwid!==claims.hwid) return unauthorized('revoked');
  return {...device,token_expires_at:new Date(claims.exp*1000).toISOString()};
}
async function signature(req:Request,device:Device,env:Env,strict=false):Promise<void>{
  const time=req.headers.get('X-Timestamp')??'',sig=req.headers.get('X-Signature')??'';
  if(!time||!sig) return unauthorized('signature','missing');
  if(!/^\d{1,15}$/.test(time)||!/^[0-9a-fA-F]{64}$/.test(sig)) return unauthorized('signature','mismatch');
  if(Math.abs(Math.floor(Date.now()/1000)-Number(time))>300) return unauthorized('clockSkew');
  const target=req.url.replace(/^https?:\/\/[^/]+/i,'');
  const body=await readSignedBody(req);
  const message=time+req.method.toUpperCase()+target+await sha256(body);
  const key=await crypto.subtle.importKey('raw',unbase64(device.signing_secret! ),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const bs=Uint8Array.from(sig.match(/../g)!,x=>parseInt(x,16));
  if(!await crypto.subtle.verify('HMAC',key,bs,enc.encode(message))) return unauthorized('signature','mismatch');
  // Original protocol logs duplicate tuples rather than refusing ordinary retries. Re-enrollment strictly requires fresh proof.
  if(!strict) return;
  await env.DB.prepare('DELETE FROM auth_replays WHERE expires_at<?').bind(Math.floor(Date.now()/1000)).run();
  const res=await env.DB.prepare('INSERT OR IGNORE INTO auth_replays(pc_id,timestamp,signature,expires_at) VALUES(?,?,?,?)')
    .bind(device.id,time,sig.toLowerCase(),Number(time)+301).run();
  if(strict&&!res.meta.changes) return unauthorized('signature','replay');
}
// Verify a fresh HMAC before the Worker sends its internal signed-proof bit. The DO
// commits the opt-in marker and new connection epoch in the same D1 transaction.
// An interrupted upgrade must never leave a legacy epoch authorized after opt-in.
export async function requireSocketProof(req:Request,device:Device,env:Env):Promise<void>{
  await signature(req,device,env,true);
}
export async function requireDevice(req:Request,env:Env):Promise<Device>{
  const d=await requireDeviceToken(bearer(req),env); await signature(req,d,env); return d;
}
export async function requirePlayer(req:Request,env:Env,device:Device):Promise<Player>{
  const token=req.headers.get('X-User-Token')??'';
  if(!token||token.length>256) return unauthorized('userToken','invalid');
  const p=await env.DB.prepare(`SELECT u.*,t.session_id,t.pc_id,t.token_hash FROM user_tokens t
    JOIN users u ON u.id=t.user_id JOIN sessions s ON s.id=t.session_id
    WHERE t.token_hash=? AND t.pc_id=? AND t.auth_version=u.auth_version AND s.pc_id=t.pc_id
      AND s.user_id=u.id AND s.ended_at IS NULL`).bind(await sha256(token),device.id).first<Player>();
  if(!allowed(p,env)) return unauthorized('userToken','invalid'); return p;
}
export async function slidePlayerToken(_req:Request,env:Env,device:Device){
  const expiresAt=after(12*hour);
  const row=await env.DB.prepare(`UPDATE user_tokens SET expires_at=? WHERE pc_id=? AND EXISTS(
    SELECT 1 FROM users u JOIN sessions s ON s.user_id=u.id WHERE u.id=user_tokens.user_id AND u.auth_version=user_tokens.auth_version
    AND u.banned=0 AND u.deleted_at IS NULL AND s.ended_at IS NULL AND s.id=user_tokens.session_id AND s.pc_id=user_tokens.pc_id)
    RETURNING user_id`).bind(expiresAt,device.id).first<{user_id:string}>();
  return row?{userId:row.user_id,expiresAt}:null;
}
export async function requireAdmin(req:Request,env:Env):Promise<User>{
  const token=bearer(req); if(!token.startsWith('pa_')||token.length>256) return unauthorized('invalid');
  const hash=await sha256(token),t=now();
  // Polling the console does not write on every read; renew at most once every five minutes.
  // Remembered private-console sessions renew while used. Legacy tokens retain their original expiry.
  const u=await env.DB.prepare(`SELECT u.*,t.last_used_at FROM admin_tokens t JOIN users u ON u.id=t.user_id
    WHERE t.token_hash=? AND t.created_at>? AND t.last_used_at>? AND t.auth_version=u.auth_version
      AND u.role='admin' AND u.deleted_at IS NULL AND u.banned=0`)
    .bind(hash,...consoleSessionCutoffs(token,applicationLogin(env),false)).first<User&{last_used_at:string}>();
  if(!allowed(u,env)||u.role!=='admin')return unauthorized('invalid');
  if(u.last_used_at<after(-5*60000)){
    const result=await env.DB.prepare(`UPDATE admin_tokens SET last_used_at=? WHERE token_hash=? AND auth_version=? AND EXISTS(
      SELECT 1 FROM users WHERE id=admin_tokens.user_id AND auth_version=admin_tokens.auth_version AND banned=0 AND deleted_at IS NULL AND role='admin')`)
      .bind(t,hash,u.auth_version).run();
    if(!result.meta.changes)return unauthorized('invalid');
  }
  return u;
}
export async function requireOperator(req:Request,env:Env):Promise<ConsolePrincipal>{
  const token=bearer(req);
  if(!token.startsWith('pcash_'))return requireAdmin(req,env);
  if(!cashiersEnabled(env)||token.length>256)return unauthorized('invalid');
  const hash=await sha256(token),t=now();
  const row=await env.DB.prepare(`SELECT c.*,t.last_used_at FROM cashier_tokens t JOIN cashiers c ON c.id=t.cashier_id
      WHERE t.token_hash=? AND t.auth_version=c.auth_version AND t.created_at>? AND t.last_used_at>? AND c.banned=0 AND c.deleted_at IS NULL`)
      .bind(hash,...consoleSessionCutoffs(token,applicationLogin(env),true)).first<CashierRow&{last_used_at:string}>();
  if(!row)return unauthorized('invalid');
  if(row.last_used_at<after(-5*60000)){
    const changed=await env.DB.prepare(`UPDATE cashier_tokens SET last_used_at=? WHERE token_hash=? AND auth_version=? AND EXISTS(
      SELECT 1 FROM cashiers WHERE id=cashier_tokens.cashier_id AND auth_version=cashier_tokens.auth_version AND banned=0 AND deleted_at IS NULL)`)
      .bind(t,hash,row.auth_version).run();
    if(!changed.meta.changes)return unauthorized('invalid');
  }
  return cashierPrincipal(row);
}
function staff(u:ConsolePrincipal){return{id:u.id,name:u.username,role:u.role==='cashier'?'cashier':'admin',active:true,pcService:true,debtWriteOff:false};}

/** Public web login gets independent per-source and global per-account attempt buckets; signed device auth is unchanged. */
async function consoleScope(req:Request,env:Env,username:unknown):Promise<{source:string;account:string}|undefined>{
  if(!applicationLogin(env))return undefined;
  const ip=req.headers.get('CF-Connecting-IP');
  if(!ip||ip.length>64||!(/^[a-f0-9:.]+$/i.test(ip)))return unauthorized('invalid');
  const source=(await sha256(ip)).slice(0,32);
  if(env.AUTH&&!(await env.AUTH.limit({key:'web:'+source})).success)fail(429,'rateLimited','Too many authentication requests');
  // Bound the number of unknown username buckets. No attacker-provided username becomes a D1 key.
  const name=norm(username);
  const known=name==='admin'||(flexibleAccounts(env)&&fixtureName(name)&&!!await env.DB.prepare("SELECT id FROM users WHERE username=? AND role='admin' AND deleted_at IS NULL").bind(name).first())||(cashiersEnabled(env)&&fixtureName(name)&&!!await env.DB.prepare('SELECT id FROM cashiers WHERE COALESCE(login_name,username)=? AND deleted_at IS NULL').bind(name).first());
  await env.DB.prepare("DELETE FROM auth_attempts WHERE scope LIKE 'web:%' AND window_at<?").bind(Date.now()-day).run();
  const bucket=known?'account:'+name:'unknown';
  return {source:'web:'+source+':'+bucket,account:'web:'+bucket};
}
async function issueCashier(env:Env,c:Cashier){
  const token=opaque(applicationLogin(env)?'pcash_remember_v1_':'pcash_'),t=now();
  const result=await env.DB.batch([
    env.DB.prepare('INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) SELECT ?,id,auth_version,?,? FROM cashiers WHERE id=? AND auth_version=? AND banned=0 AND deleted_at IS NULL').bind(await sha256(token),t,t,c.id,c.auth_version),
    env.DB.prepare('INSERT INTO auth_events(id,kind,cashier_id,at) VALUES(?,?,?,?)').bind(crypto.randomUUID(),'privateAdminLogin',c.id,t)
  ]);
  if(!result[0]!.meta.changes)return unauthorized('invalid');
  return json({token,staff:staff(c),shift:null});
}
async function loginConsole(req:Request,env:Env){
  const b=await readJson<Record<string,unknown>>(req,4096),name=norm(b.username),scopes=await consoleScope(req,env,b.username),scope=scopes?.source,accountScope=scopes?.account;
  if(applicationLogin(env)&&(typeof b.password!=='string'||!b.password||b.password.length>64)){
    await attempt(req,env,scope!);await attempt(req,env,accountScope!);
    return unauthorized('badCredentials');
  }
  if(cashiersEnabled(env)){
    const c=await env.DB.prepare('SELECT * FROM cashiers WHERE COALESCE(login_name,username)=? AND deleted_at IS NULL').bind(name).first<CashierRow>();
    if(c){
      const key=scope??('cashier:'+name);
      await attempt(req,env,key);
      if(accountScope)await attempt(req,env,accountScope);
      if(!await runPassword(env,c.password_hash,text(b.password,64))||c.banned)return unauthorized('badCredentials');
      const fresh=await env.DB.prepare('SELECT * FROM cashiers WHERE id=? AND auth_version=? AND password_hash=? AND banned=0 AND deleted_at IS NULL').bind(c.id,c.auth_version,c.password_hash).first<CashierRow>();
      if(!fresh)return unauthorized('badCredentials');
      await success(env,key);if(accountScope)await success(env,accountScope);
      return issueCashier(env,cashierPrincipal(fresh));
    }
  }
  // Direct login has no Access perimeter. Unknown usernames use a common bucket and dummy KDF.
  if(applicationLogin(env)&&!accountScope?.startsWith('web:account:')){
    await attempt(req,env,scope!);await attempt(req,env,accountScope!);
    await runPassword(env,null,text(b.password,64));
    return unauthorized('badCredentials');
  }
  return issueAdmin(env,await verifyPrivateAdmin(req,env,b.username,b.password,scope,accountScope));
}
async function issueAdmin(env:Env,u:User){
  const token=opaque(applicationLogin(env)?'pa_remember_v1_':'pa_'),t=now();
  const result=await env.DB.batch([
    env.DB.prepare(`INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) SELECT ?,id,auth_version,?,? FROM users WHERE id=? AND auth_version=? AND role='admin' AND banned=0 AND deleted_at IS NULL`).bind(await sha256(token),t,t,u.id,u.auth_version),
    env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,at) VALUES(?,?,?,?)').bind(crypto.randomUUID(),'privateAdminLogin',u.id,t)
  ]);
  if(!result[0]!.meta.changes) return unauthorized('invalid');
  return json({token,staff:staff(u),shift:null});
}
type EnrollmentRow={id:string;token_hash:string;number:number;created_by:string;created_at:string;expires_at:string;revoked_at:string|null;consumed_at:string|null;pc_id:string|null;identity_hash:string|null;completed_at:string|null;discarded_at:string|null};
const enrollmentPath='/api/v1/admin/enrollment-keys';
const enrollmentItem=(e:EnrollmentRow)=>({id:e.id,number:e.number,createdAt:e.created_at,expiresAt:e.expires_at,revokedAt:e.revoked_at,consumedAt:e.consumed_at,pcId:e.pc_id,completedAt:e.completed_at,discardedAt:e.discarded_at,status:e.discarded_at?'discarded':e.completed_at?'completed':e.revoked_at?'revoked':e.expires_at<=now()?'expired':e.consumed_at?'pending':'issued'});
const enrollmentActive=(e:EnrollmentRow|null):e is EnrollmentRow=>!!e&&!e.revoked_at&&!e.completed_at&&e.expires_at>now();
async function enrollmentAdmin(req:Request,env:Env,path:string):Promise<Response>{
  const admin=await requireAdmin(req,env),t=now();
  if(path===enrollmentPath&&req.method==='GET'){
    const rows=(await env.DB.prepare('SELECT * FROM enrollment_keys ORDER BY created_at DESC LIMIT 100').all<EnrollmentRow>()).results;
    return json({items:rows.map(enrollmentItem)});
  }
  const adminTokenHash=await sha256(bearer(req));
  const adminGuard="EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=?)";
  if(path===enrollmentPath&&req.method==='POST'){
    const b=await readJson<Record<string,unknown>>(req,1024),number=b.number;
    if(typeof number!=='number'||!Number.isInteger(number)||number<1||number>5)return fail(400,'validation','Choose EZ1 to EZ5');
    const id=crypto.randomUUID(),key=opaque('ezek_'),hash=await sha256(key),expires=after(15*60000);
    const created=await env.DB.batch([
      env.DB.prepare("INSERT INTO enrollment_keys(id,token_hash,number,created_by,created_at,expires_at) SELECT ?,?,?,?,?,? WHERE "+adminGuard+" AND NOT EXISTS(SELECT 1 FROM devices WHERE number=?) AND NOT EXISTS(SELECT 1 FROM enrollment_keys WHERE number=? AND expires_at>? AND revoked_at IS NULL AND completed_at IS NULL)").bind(id,hash,number,admin.id,t,expires,admin.id,admin.auth_version,adminTokenHash,number,number,t),
      env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,at,detail) SELECT ?,'pcEnrollmentIssued',?,?,? WHERE EXISTS(SELECT 1 FROM enrollment_keys WHERE id=?)").bind(crypto.randomUUID(),admin.id,t,'EZ'+number,id)
    ]);
    if(!created[0]?.meta.changes)return fail(409,'conflict','PC seat already occupied or reserved');
    const row=await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=?').bind(id).first<EnrollmentRow>();
    if(!row)return fail(409,'conflict','Enrollment unavailable');
    // This is the only response containing the plaintext capability.
    return json({key,item:enrollmentItem(row)});
  }
  const m=path.match(/^\/api\/v1\/admin\/enrollment-keys\/([a-f0-9-]{36})\/revoke$/i);
  if(m&&req.method==='POST'){
    const row=await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=?').bind(m[1]).first<EnrollmentRow>();
    if(!row)return fail(404,'notFound','Enrollment not found');
    if(row.completed_at)return fail(409,'conflict','Enrollment already completed');
    if(row.revoked_at)return json({item:enrollmentItem(row)});
    const result=await env.DB.batch([
      env.DB.prepare("UPDATE enrollment_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL AND completed_at IS NULL AND "+adminGuard).bind(t,row.id,admin.id,admin.auth_version,adminTokenHash),
      // Release a seat only if its pending scoped device has never had credentials. Keep its historical record.
      env.DB.prepare("UPDATE devices SET approved=0,number=(SELECT max(coalesce(max(number),999),999)+1 FROM devices) WHERE id=? AND number BETWEEN 1 AND 5 AND signing_secret IS NULL AND credentials_version=0 AND EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND pc_id=devices.id AND revoked_at=? AND completed_at IS NULL)").bind(row.pc_id,row.id,t),
      env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,pc_id,at,detail) SELECT ?,'pcEnrollmentRevoked',?,?,?,? WHERE EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND revoked_at=?)").bind(crypto.randomUUID(),admin.id,row.pc_id,t,'EZ'+row.number,row.id,t)
    ]);
    if(!result[0]?.meta.changes)return fail(409,'conflict','Enrollment changed');
    return json({item:enrollmentItem((await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=?').bind(row.id).first<EnrollmentRow>())!)});
  }
  const discard=path.match(/^\/api\/v1\/admin\/enrollment-keys\/([a-f0-9-]{36})\/discard$/i);
  if(discard&&req.method==='POST'){
    const row=await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=?').bind(discard[1]).first<EnrollmentRow>();
    if(!row)return fail(404,'notFound','Enrollment not found');
    if(row.discarded_at)return json({item:enrollmentItem(row)});
    if(!row.pc_id||row.completed_at||(!row.revoked_at&&row.expires_at>t))return fail(409,'conflict','Only expired or revoked pending enrollment can be discarded');
    const archivedHwid='retired-enrollment-'+crypto.randomUUID();
    try{await env.DB.batch([
      env.DB.prepare("UPDATE devices SET deleted_at=?,hwid=?,number=(SELECT max(coalesce(max(number),999),999)+1 FROM devices) WHERE id=? AND approved=0 AND deleted_at IS NULL AND signing_secret IS NULL AND credentials_version=0 AND NOT EXISTS(SELECT 1 FROM sessions WHERE pc_id=devices.id) AND NOT EXISTS(SELECT 1 FROM user_tokens WHERE pc_id=devices.id) AND NOT EXISTS(SELECT 1 FROM refresh_tokens WHERE pc_id=devices.id) AND EXISTS(SELECT 1 FROM enrollment_keys k WHERE k.id=? AND k.pc_id=devices.id AND k.completed_at IS NULL AND k.discarded_at IS NULL AND (k.revoked_at IS NOT NULL OR k.expires_at<=?)) AND "+adminGuard).bind(t,archivedHwid,row.pc_id,row.id,t,admin.id,admin.auth_version,adminTokenHash),
      env.DB.prepare("UPDATE enrollment_keys SET revoked_at=COALESCE(revoked_at,?),discarded_at=? WHERE id=? AND completed_at IS NULL AND discarded_at IS NULL AND EXISTS(SELECT 1 FROM devices WHERE id=enrollment_keys.pc_id AND deleted_at=? AND hwid=?)").bind(t,t,row.id,t,archivedHwid),
      env.DB.prepare("INSERT INTO enrollment_transition_guard(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND discarded_at=?) AND EXISTS(SELECT 1 FROM devices WHERE id=? AND deleted_at=? AND hwid=?) THEN 1 ELSE 0 END").bind(row.id,t,row.pc_id,t,archivedHwid),
      env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,pc_id,at,detail) VALUES(?,'pcEnrollmentDiscarded',?,?,?,?)").bind(crypto.randomUUID(),admin.id,row.pc_id,t,'EZ'+row.number),
      env.DB.prepare('DELETE FROM enrollment_transition_guard')
    ]);}catch{return fail(409,'conflict','Pending PC cannot be discarded. Revoke the enrollment first if approved.');}
    return json({item:enrollmentItem((await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=?').bind(row.id).first<EnrollmentRow>())!)});
  }
  return fail(405,'methodNotAllowed','Method not allowed');
}
type RegistrationIdentity={hwid:string;name:string;ip:string;mac:string;version:string;hardware:string;identityHash:string};
async function claimEnrollment(env:Env,e:EnrollmentRow,r:RegistrationIdentity):Promise<{key:EnrollmentRow;device:Device}>{
  const t=now();
  if(!enrollmentActive(e))return unauthorized('clubKey');
  if(!e.pc_id){
    const id=crypto.randomUUID();
    try{
      await env.DB.batch([
        env.DB.prepare("INSERT INTO devices(id,hwid,machine_name,number,ip_address,mac_address,agent_version,hardware) SELECT ?,?,?,(SELECT max(coalesce(max(number),999),999)+1 FROM devices),?,?,?,? FROM enrollment_keys k WHERE k.id=? AND k.token_hash=? AND k.pc_id IS NULL AND k.revoked_at IS NULL AND k.completed_at IS NULL AND k.expires_at>? AND NOT EXISTS(SELECT 1 FROM devices WHERE hwid=? OR number=k.number)").bind(id,r.hwid,r.name,r.ip,r.mac,r.version,r.hardware,e.id,e.token_hash,t,r.hwid),
        env.DB.prepare("UPDATE enrollment_keys SET consumed_at=?,pc_id=?,identity_hash=? WHERE id=? AND token_hash=? AND pc_id IS NULL AND revoked_at IS NULL AND completed_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM devices WHERE id=? AND hwid=? AND approved=0 AND signing_secret IS NULL AND deleted_at IS NULL)").bind(t,id,r.identityHash,e.id,e.token_hash,t,id,r.hwid),
        env.DB.prepare("INSERT INTO enrollment_transition_guard(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND pc_id=? AND identity_hash=?) THEN 1 ELSE 0 END").bind(e.id,id,r.identityHash),
        env.DB.prepare("DELETE FROM enrollment_transition_guard")
      ]);
    }catch{/* Concurrent claim can only be resumed after rechecking exact immutable binding below. */}
  }
  const fresh=await env.DB.prepare('SELECT * FROM enrollment_keys WHERE id=? AND token_hash=?').bind(e.id,e.token_hash).first<EnrollmentRow>();
  if(!enrollmentActive(fresh)||!fresh.pc_id||fresh.identity_hash!==r.identityHash)return unauthorized('clubKey');
  const d=await env.DB.prepare('SELECT * FROM devices WHERE id=? AND hwid=? AND deleted_at IS NULL').bind(fresh.pc_id,r.hwid).first<Device>();
  if(!d||d.signing_secret||d.credentials_version!==0)return unauthorized('clubKey');
  return {key:fresh,device:d};
}
async function register(req:Request,env:Env){
  const key=req.headers.get('X-Club-Key')??'';
  if(!key||key.length>4096)return unauthorized('clubKey');
  const keyHash=await sha256(key),legacy=equal(keyHash,env.CLUB_KEY_HASH.toLowerCase());
  const enrollment=!legacy&&/^ezek_[A-Za-z0-9_-]{43}$/.test(key)?await env.DB.prepare('SELECT * FROM enrollment_keys WHERE token_hash=?').bind(keyHash).first<EnrollmentRow>():null;
  if(!legacy&&!enrollmentActive(enrollment))return unauthorized('clubKey');
  const proof=req.clone(),b=await readJson<Record<string,unknown>>(req);
  const hwid=text(b.hwid),name=text(b.machineName,128),version=text(b.agentVersion,64);
  // Offline Windows Sandbox has no network adapter. Only loopback MODE=local may use fixture metadata.
  const ip=text(env.MODE==='local' && (b.ipAddress==null || b.ipAddress==='') ? '127.0.0.1' : b.ipAddress);
  const mac=text(env.MODE==='local' && (b.macAddress==null || b.macAddress==='') ? '02:00:00:00:00:01' : b.macAddress);
  if(!b.hardware||typeof b.hardware!=='object'||Array.isArray(b.hardware)) fail(400,'validation','Hardware required');
  let scoped:EnrollmentRow|null=null;
  let d:Device|null=null;
  if(enrollment){
    // Existing clients authenticate initial enrollment with a high-entropy bearer. Bind all retries
    // to the same declared stable machine identity, excluding volatile IP and version.
    const guid=b.machineGuid===undefined||b.machineGuid===null?'':text(b.machineGuid,128).toLowerCase();
    const macs=b.macAddresses===undefined||b.macAddresses===null?[]:b.macAddresses;
    if(!Array.isArray(macs)||macs.length>8||macs.some(x=>typeof x!=='string'||x.length>64))return fail(400,'validation','Invalid machine identity');
    const stableMacs=[...new Set((macs.length?macs:[mac]).map(x=>String(x).toLowerCase()))].sort();
    const identityHash=await sha256(JSON.stringify([hwid,name.toLowerCase(),guid,stableMacs]));
    const claim=await claimEnrollment(env,enrollment,{hwid,name,ip,mac,version,hardware:JSON.stringify(b.hardware),identityHash});
    d=claim.device;scoped=claim.key;
  }else{
    d=await env.DB.prepare('SELECT * FROM devices WHERE hwid=?').bind(hwid).first<Device>();
    // The shared key cannot bypass an incomplete scoped enrollment.
    if(d&&await env.DB.prepare('SELECT id FROM enrollment_keys WHERE pc_id=? AND completed_at IS NULL').bind(d.id).first())return unauthorized('clubKey');
  }
  if(!d&&!scoped){
    const id=crypto.randomUUID();
    await env.DB.prepare(`INSERT OR IGNORE INTO devices(id,hwid,machine_name,number,ip_address,mac_address,agent_version,hardware)
      SELECT ?,?,?,max(coalesce(max(number),999),999)+1,?,?,?,? FROM devices`).bind(id,hwid,name,ip,mac,version,JSON.stringify(b.hardware)).run();
    d=await env.DB.prepare('SELECT * FROM devices WHERE hwid=?').bind(hwid).first<Device>();
  }
  if(!d||d.deleted_at||!d.approved) return fail(403,'forbidden','PC is waiting for approval',{reason:'pendingApproval',pcId:d?.id});
  if(scoped&&(d.number!==scoped.number||d.signing_secret||d.credentials_version!==0))return unauthorized('clubKey');
  if(d.signing_secret) await signature(proof,d,env,true);
  const secret=base64(random()),token=opaque(),cv=d.credentials_version+1,hash=await sha256(token);
  const issued=now();
  const scopedGuard=scoped?" AND signing_secret IS NULL AND number=? AND EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND pc_id=devices.id AND identity_hash=? AND revoked_at IS NULL AND completed_at IS NULL AND expires_at>?)":"";
  const statements=[
    env.DB.prepare(`UPDATE devices SET signing_secret=?,credentials_version=?,machine_name=?,ip_address=?,mac_address=?,agent_version=?,hardware=?,last_seen_at=? WHERE id=? AND credentials_version=? AND approved=1 AND deleted_at IS NULL`+scopedGuard)
      .bind(secret,cv,name,ip,mac,version,JSON.stringify(b.hardware),issued,d.id,d.credentials_version,...(scoped?[scoped.number,scoped.id,scoped.identity_hash,issued]:[])),
    env.DB.prepare(`INSERT INTO refresh_tokens(token_hash,pc_id,credentials_version,expires_at) SELECT ?,id,?,? FROM devices WHERE id=? AND credentials_version=? AND signing_secret=?`)
      .bind(hash,cv,after(30*day),d.id,cv,secret)
  ];
  if(scoped)statements.push(
    env.DB.prepare("UPDATE enrollment_keys SET completed_at=? WHERE id=? AND pc_id=? AND identity_hash=? AND revoked_at IS NULL AND completed_at IS NULL AND expires_at>? AND EXISTS(SELECT 1 FROM devices WHERE id=? AND signing_secret=? AND credentials_version=?)").bind(issued,scoped.id,d.id,scoped.identity_hash,issued,d.id,secret,cv),
    env.DB.prepare("INSERT INTO enrollment_transition_guard(ok) SELECT CASE WHEN EXISTS(SELECT 1 FROM enrollment_keys WHERE id=? AND completed_at=?) AND EXISTS(SELECT 1 FROM refresh_tokens WHERE token_hash=? AND pc_id=?) THEN 1 ELSE 0 END").bind(scoped.id,issued,hash,d.id),
    env.DB.prepare("DELETE FROM enrollment_transition_guard")
  );
  let result:D1Result[];
  try{result=await env.DB.batch(statements);}catch{return unauthorized('revoked');}
  if(!result[0]!.meta.changes||!result[1]!.meta.changes) return unauthorized('revoked');
  await closeDeviceSocket(env,d.id).catch(()=>{});
  d=(await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(d.id).first<Device>())!;
  return json({pcId:d.id,pc:{...await pcDto(d,env),hwid:d.hwid},...await access(env,d),refreshToken:token,signingSecret:secret,serverTime:now(),config:await buildConfig(d,env)});
}
async function refresh(req:Request,env:Env){
  const b=await readJson<Record<string,unknown>>(req),hash=await sha256(text(b.refreshToken,256)),hwid=text(b.hwid),t=now();
  const row=await env.DB.prepare('SELECT * FROM refresh_tokens WHERE token_hash=?').bind(hash).first<{pc_id:string;credentials_version:number;expires_at:string;used_at:string|null}>();
  if(!row) return unauthorized('revoked');
  const d=await env.DB.prepare('SELECT * FROM devices WHERE id=?').bind(row.pc_id).first<Device>();
  if(!d||d.deleted_at||!d.approved||!d.signing_secret||d.hwid!==hwid||row.credentials_version!==d.credentials_version) return unauthorized('revoked');
  if(row.used_at){
    await env.DB.prepare('UPDATE devices SET credentials_version=credentials_version+1 WHERE id=? AND credentials_version=?').bind(d.id,d.credentials_version).run();
    await closeDeviceSocket(env,d.id).catch(()=>{});
    return unauthorized('reused');
  }
  if(row.expires_at<t) return unauthorized('expired');
  const next=opaque(),marker=crypto.randomUUID();
  // Unique claim marker makes concurrent rotation atomic; a reused refresh token revokes the credential generation.
  const claim=t+'#'+marker;
  const res=await env.DB.batch([
    env.DB.prepare('UPDATE refresh_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL').bind(claim,hash),
    env.DB.prepare('INSERT INTO refresh_tokens(token_hash,pc_id,credentials_version,expires_at) SELECT ?,pc_id,credentials_version,? FROM refresh_tokens WHERE token_hash=? AND used_at=?').bind(await sha256(next),after(30*day),hash,claim)
  ]);
  if(!res[0]!.meta.changes||!res[1]!.meta.changes){
    await env.DB.prepare('UPDATE devices SET credentials_version=credentials_version+1 WHERE id=? AND credentials_version=?').bind(d.id,d.credentials_version).run();
    await closeDeviceSocket(env,d.id).catch(()=>{});
    return unauthorized('reused');
  }
  return json({...await access(env,d),refreshToken:next});
}
async function playerLogin(req:Request,env:Env){
  const d=await requireDevice(req,env),b=await readJson<Record<string,unknown>>(req);
  if(b.kind!=='password') return denied('passwordOnly');
  if(b.pcId!==d.id||b.hwid!==d.hwid) return denied('pcMismatch');
  const u=await credentials(req,env,b.username,b.password);
  let s=await env.DB.prepare('SELECT * FROM sessions WHERE pc_id=? AND ended_at IS NULL').bind(d.id).first<Session>();
  if(d.maintenance&&u.role!=='admin'&&s?.user_id!==u.id) return denied('pcMaintenance');
  if(s&&s.user_id!==u.id) return denied('pcOccupied');
  const elsewhere=u.role==='admin'?null:await env.DB.prepare('SELECT * FROM sessions WHERE user_id=? AND pc_id<>? AND ended_at IS NULL').bind(u.id,d.id).first<Session>();
  if(elsewhere && b.endElsewhere!==true){
    const pc=await env.DB.prepare('SELECT machine_name FROM devices WHERE id=?').bind(elsewhere.pc_id).first<{machine_name:string}>();
    return fail(409,'conflict','Active session elsewhere',{reason:'activeSessionElsewhere',pcId:elsewhere.pc_id,pcName:pc?.machine_name??''});
  }
  const token=opaque(),hash=await sha256(token),expiresAt=after(12*hour),t=now(),sid=s?.id??crypto.randomUUID();
  const guard='EXISTS(SELECT 1 FROM users WHERE id=? AND auth_version=? AND banned=0 AND deleted_at IS NULL) AND EXISTS(SELECT 1 FROM devices WHERE id=? AND credentials_version=? AND approved=1 AND deleted_at IS NULL AND (maintenance=0 OR ?=1 OR EXISTS(SELECT 1 FROM sessions ms WHERE ms.pc_id=devices.id AND ms.user_id=? AND ms.ended_at IS NULL)))';
  const statements:D1PreparedStatement[]=[];
  if(elsewhere){
    statements.push(env.DB.prepare(`UPDATE sessions SET ended_at=?,end_reason='user' WHERE id=? AND ended_at IS NULL AND ${guard} AND NOT EXISTS(SELECT 1 FROM sessions WHERE pc_id=? AND ended_at IS NULL)`).bind(t,elsewhere.id,u.id,u.auth_version,d.id,d.credentials_version,u.role==='admin'?1:0,u.id,d.id));
    statements.push(env.DB.prepare('DELETE FROM user_tokens WHERE session_id=? AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND ended_at=?)').bind(elsewhere.id,elsewhere.id,t));
  }
  if(!s) statements.push(env.DB.prepare(`INSERT INTO sessions(id,pc_id,user_id,started_at,private_admin) SELECT ?,?,?,?,? WHERE ${guard}`).bind(sid,d.id,u.id,t,u.role==='admin'?1:0,u.id,u.auth_version,d.id,d.credentials_version,u.role==='admin'?1:0,u.id));
  if(!s) statements.push(env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at) SELECT ?,?,user_id,pc_id,started_at FROM sessions WHERE id=? AND started_at=?').bind(crypto.randomUUID(),'sessionOpen',sid,t));
  if(elsewhere) statements.push(env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at) SELECT ?,?,user_id,pc_id,ended_at FROM sessions WHERE id=? AND ended_at=?').bind(crypto.randomUUID(),'sessionEnded',elsewhere.id,t));
  statements.push(env.DB.prepare(`INSERT INTO user_tokens(token_hash,user_id,pc_id,session_id,auth_version,expires_at)
    SELECT ?,?,?,?,?,? WHERE ${guard} AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND ended_at IS NULL AND user_id=? AND pc_id=?)
    ON CONFLICT(user_id,pc_id) DO UPDATE SET token_hash=excluded.token_hash,session_id=excluded.session_id,auth_version=excluded.auth_version,expires_at=excluded.expires_at`)
    .bind(hash,u.id,d.id,sid,u.auth_version,expiresAt,u.id,u.auth_version,d.id,d.credentials_version,u.role==='admin'?1:0,u.id,sid,u.id,d.id));
  let result:D1Result[];
  try{result=await env.DB.batch(statements);}catch{return fail(409,'conflict','Session changed; retry sign-in',{reason:'pcOccupied'});}
  if(!result.at(-1)?.meta.changes) return unauthorized('invalid');
  s=await env.DB.prepare('SELECT * FROM sessions WHERE id=?').bind(sid).first<Session>();
  if(!s)return unauthorized('invalid');
  if(elsewhere) await sendPush(env,elsewhere.pc_id,'userRevoked',{userId:u.id,reason:'signedInElsewhere'});
  return json({user:userDto(u),session:sessionDto(s),accessToken:token,refreshToken:opaque(),expiresAt,offlineHash:null,handoffSessionId:null});
}
async function logoutPlayer(req:Request,env:Env){
  const d=await requireDevice(req,env),token=req.headers.get('X-User-Token')??'';
  const u=token ? await env.DB.prepare('SELECT u.*,t.session_id,t.pc_id,t.token_hash FROM user_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.pc_id=? AND t.auth_version=u.auth_version').bind(await sha256(token),d.id).first<Player>() : null;
  if(!allowed(u,env))return unauthorized('userToken','invalid');
  const b=await readJson<Record<string,unknown>>(req); if(typeof b.reason!=='string')fail(400,'validation','Reason required');
  const t=now();
  await env.DB.batch([
    env.DB.prepare('UPDATE sessions SET ended_at=?,end_reason=? WHERE id=? AND ended_at IS NULL AND EXISTS(SELECT 1 FROM user_tokens WHERE token_hash=? AND session_id=sessions.id)').bind(t,'user',u.session_id,u.token_hash),
    env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at) SELECT ?,?,user_id,pc_id,ended_at FROM sessions WHERE id=? AND ended_at=?').bind(crypto.randomUUID(),'sessionEnded',u.session_id,t),
    env.DB.prepare('DELETE FROM user_tokens WHERE token_hash=?').bind(u.token_hash)
  ]);
  return new Response(null,{status:204});
}

type AccountRole='member'|'admin'|'cashier';
type AccountTable='users'|'cashiers';
const accountTable=(role:AccountRole):AccountTable=>role==='cashier'?'cashiers':'users';

async function homeAccounts(req:Request,env:Env,admin:User):Promise<Response>{
  const manage=admin.username==='admin'||env.FLEXIBLE_ACCOUNTS==='1';
  if(!manage&&cashiersEnabled(env))return denied('ownerOnly','Only the root administrator can manage accounts');
  if(req.method==='GET'){
    const r=await env.DB.prepare("SELECT u.*,EXISTS(SELECT 1 FROM sessions s WHERE s.user_id=u.id AND s.ended_at IS NULL) AS signed_in FROM users u WHERE u.deleted_at IS NULL ORDER BY username LIMIT 100").all<User&{signed_in:number}>();
    const cashierRows=cashiersEnabled(env)?(await env.DB.prepare("SELECT c.*,EXISTS(SELECT 1 FROM cashier_tokens t WHERE t.cashier_id=c.id AND t.auth_version=c.auth_version AND t.created_at>? AND t.last_used_at>?) AS signed_in FROM cashiers c WHERE c.deleted_at IS NULL ORDER BY COALESCE(login_name,username) LIMIT 50").bind(after(-day),after(-hour)).all<CashierRow&{signed_in:number}>()).results:[];
    const users=r.results.filter(u=>!u.deleted_at).map(u=>({id:u.id,username:u.username,displayName:u.display_name,role:u.role,exists:true,passwordSet:!!u.password_hash,active:!u.banned,signedIn:!!u.signed_in}));
    const cashiers=cashierRows.filter(c=>!c.deleted_at).map(c=>({id:c.id,username:c.login_name??c.username,displayName:c.display_name,role:'cashier' as const,exists:true,passwordSet:true,active:!c.banned,signedIn:!!c.signed_in}));
    return json({manageable:manage,allowFlexibleAccounts:flexibleAccounts(env),cashiersEnabled:cashiersEnabled(env),items:[...users,...cashiers]});
  }
  if(req.method!=='POST')return fail(405,'methodNotAllowed','Method not allowed');
  if(!manage)return denied('ownerOnly','Only the root administrator can manage accounts');
  const b=await readJson<Record<string,unknown>>(req),username=norm(b.username);
  if(!fixtureName(username)||typeof b.username!=='string'||b.username.trim().length>32|| (b.action!==undefined&&b.action!=='create'&&b.action!=='edit'&&b.action!=='delete'))return fail(400,'validation','Invalid username or action');
  if(!flexibleAccounts(env)&&!names.includes(username as typeof names[number])&&b.role!=='cashier')return denied('fixedAccountRole');
  const oldUser=await env.DB.prepare('SELECT * FROM users WHERE username=? AND archived_username IS NULL').bind(username).first<User>();
  const oldCashier=cashiersEnabled(env)?await env.DB.prepare('SELECT * FROM cashiers WHERE COALESCE(login_name,username)=? AND archived_username IS NULL').bind(username).first<CashierRow>():null;
  const liveUser=oldUser&&!oldUser.deleted_at?oldUser:null,liveCashier=oldCashier&&!oldCashier.deleted_at?cashierPrincipal(oldCashier):null;
  if(liveUser&&liveCashier)return fail(409,'conflict','Duplicate active identity');
  const old:ConsolePrincipal|null=liveUser??liveCashier;
  const deleting=b.action==='delete';
  if(b.action==='create'&&old)return fail(409,'conflict','Username already exists');
  const reusing=!old&&!!(oldUser||oldCashier)&&b.action==='create'&&flexibleAccounts(env);
  if((b.action==='edit'||deleting)&&!old)return fail(404,'notFound','Account does not exist');
  if(!old&&(oldUser||oldCashier)&&!reusing)return fail(409,'conflict','Use create to reuse a deleted login');
  const role=b.role===undefined?(old?.role??(username==='admin'?'admin':'member')):b.role;
  if(role!=='admin'&&role!=='member'&&role!=='cashier')return fail(400,'validation','Invalid role');
  if(role==='cashier'&&!cashiersEnabled(env))return denied('fixedAccountRole');
  if(!flexibleAccounts(env)&&(deleting||old&&old.role!==role))return denied('fixedAccountRole');
  if(!flexibleAccounts(env)&&role!=='cashier'&&role!==(username==='admin'?'admin':'member'))return denied('fixedAccountRole');
  const active=b.active===undefined?(old?!old.banned:true):b.active;
  if(typeof active!=='boolean')return fail(400,'validation','Invalid account state');
  if(username==='admin'&&(admin.username!=='admin'||deleting||role!=='admin'||!active))return denied('rootAccountProtected','The root administrator cannot be disabled, deleted or demoted');
  if(old?.id===admin.id&&(deleting||role!=='admin'||!active))return denied('selfAccountProtected','Administrator cannot delete, disable or demote their own active account');
  const displayName=b.displayName===undefined?(old?.display_name??username):b.displayName;
  if(typeof displayName!=='string'||!displayName.trim()||displayName.length>80||/[\u0000-\u001f\u007f]/.test(displayName))return fail(400,'validation','Invalid display name');
  const password=b.password;
  if(password!==undefined&&(typeof password!=='string'||!password||password.length>64))return fail(400,'validation','Invalid password length');
  if(!old&&typeof password!=='string')return fail(400,'validation','Password required');
  if(!old&&username==='admin')return denied('bootstrapRequired');
  const hash=typeof password==='string'?await encodePassword(env,password):old?.password_hash;
  if(!deleting&&!hash)return fail(400,'validation','Password required');
  if(!deleting&&old&&password===undefined&&old.role===role&&old.banned===Number(!active)&&old.display_name===displayName.trim())return json({id:old.id,username,role});

  const nonce=crypto.randomUUID(),t=now(),rootGuard="EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin' AND auth_version=? AND banned=0 AND deleted_at IS NULL)";
  const marker=(table:AccountTable)=>"EXISTS(SELECT 1 FROM "+table+" WHERE id=? AND account_edit_id=?)";
  const source=old?accountTable(old.role):null,target=accountTable(role),converting=!!old&&!deleting&&source!==target;
  const targetOld=old?(target==='users'?oldUser:oldCashier):null;
  const targetId=deleting?old!.id:targetOld?.id??crypto.randomUUID();
  const activePcs=liveUser?await env.DB.prepare('SELECT pc_id FROM sessions WHERE user_id=? AND ended_at IS NULL').bind(liveUser.id).all<{pc_id:string}>():null;
  const statements:D1PreparedStatement[]=[];
  const archived:{table:AccountTable;id:string}[]=[];
  // An explicit create after deletion starts a new generation, not a revival of an old principal.
  if(reusing){
    for(const [table,row] of [['users',oldUser],['cashiers',oldCashier]] as const){
      if(!row)continue;
      const key=table==='users'?'username':'login_name',name=table==='users'?'username':'COALESCE(login_name,username)';
      const archiveName='z'+crypto.randomUUID().replace(/-/g,'').slice(0,30);
      statements.push(env.DB.prepare("UPDATE "+table+" SET "+key+"=?,archived_username=?,password_hash="+(table==='users'?"NULL":"'retired'")+",banned=1,auth_version=auth_version+1,account_edit_id=? WHERE id=? AND auth_version=? AND deleted_at IS NOT NULL AND archived_username IS NULL AND "+name+"=? AND "+rootGuard).bind(archiveName,username,nonce,row.id,row.auth_version,username,admin.id,admin.auth_version));
      archived.push({table,id:row.id});
    }
  }
  // A change of principal type retires the source but leaves its immutable historical identity intact.
  if(old&&(deleting||converting)){
    statements.push(env.DB.prepare("UPDATE "+source+" SET banned=1,deleted_at=?,password_hash="+(source==='users'?"NULL":"'retired'")+",auth_version=auth_version+1,account_edit_id=? WHERE id=? AND auth_version=? AND deleted_at IS NULL AND "+rootGuard).bind(t,nonce,old.id,old.auth_version,admin.id,admin.auth_version));
  }
  if(!deleting){
    const guard=converting?marker(source!):rootGuard;
    const guardValues=converting?[old!.id,nonce]:[admin.id,admin.auth_version];
    const limit=target==='users'?100:50;
    const capacity=" AND (SELECT COUNT(*) FROM "+target+" WHERE deleted_at IS NULL)<"+limit;
    if(targetOld){
      // Restore only a previously retired counterpart. This is never used to recreate a fully deleted account.
      const query="UPDATE "+target+" SET "+(target==='users'?"role=?,":"")+"banned=?,display_name=?,password_hash=?,auth_version=auth_version+1,account_edit_id=?,deleted_at=NULL WHERE id=? AND auth_version=? AND deleted_at IS "+(converting?"NOT NULL":"NULL")+" AND "+guard+(converting?capacity:"");
      statements.push(env.DB.prepare(query).bind(...(target==='users'?[role]:[]),Number(!active),displayName.trim(),hash,nonce,targetId,targetOld.auth_version,...guardValues));
    }else{
      const other=target==='users'?"cashiers":"users";
      const otherName=target==='users'?"COALESCE(login_name,username)":"username";
      const otherGuard=(!cashiersEnabled(env)&&target==='users')?"":" AND NOT EXISTS(SELECT 1 FROM "+other+" WHERE "+otherName+"=?"+(converting?" AND deleted_at IS NULL":"")+")";
      const columns=target==='users'?"id,username,role,banned,display_name,password_hash,account_edit_id":"id,username,login_name,banned,display_name,password_hash,account_edit_id";
      const values=target==='users'?[targetId,username,role,Number(!active),displayName.trim(),hash,nonce]:[targetId,"c"+crypto.randomUUID().replace(/-/g,"").slice(0,30),username,Number(!active),displayName.trim(),hash,nonce];
      statements.push(env.DB.prepare("INSERT INTO "+target+"("+columns+") SELECT ?,?,?,?,?,?,? WHERE "+guard+capacity+otherGuard).bind(...values,...guardValues,...(otherGuard?[username]:[])));
    }
  }
  // A failed guard must roll back the entire atomic D1 batch, never leave half a conversion committed.
  const check=(deleting?marker(source!):marker(target)+(converting?" AND "+marker(source!):""))+archived.map(a=>" AND "+marker(a.table)).join('');
  statements.push(env.DB.prepare("INSERT INTO account_transition_guard(ok) SELECT CASE WHEN "+check+" THEN 1 ELSE 0 END").bind(...(deleting?[old!.id,nonce]:[targetId,nonce,...(converting?[old!.id,nonce]:[])]),...archived.flatMap(a=>[a.id,nonce])));
  const revoke=(table:AccountTable,id:string)=>{
    if(table==='cashiers')statements.push(env.DB.prepare('DELETE FROM cashier_tokens WHERE cashier_id=?').bind(id));
    else statements.push(
      env.DB.prepare('DELETE FROM user_tokens WHERE user_id=?').bind(id),
      env.DB.prepare('DELETE FROM admin_tokens WHERE user_id=?').bind(id),
      env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,pc_id,at,detail) SELECT lower(hex(randomblob(16))),'sessionEnded',user_id,pc_id,?,? FROM sessions WHERE user_id=? AND ended_at IS NULL").bind(t,'accountUpdated',id),
      env.DB.prepare("UPDATE sessions SET ended_at=?,end_reason='user' WHERE user_id=? AND ended_at IS NULL").bind(t,id));
  };
  if(old)revoke(source!,old.id);
  for(const a of archived)revoke(a.table,a.id);
  if(reusing){
    // Retired generations must not carry stale account/IP login failures into the new account.
    const suffix=':account:'+username;
    statements.push(env.DB.prepare("DELETE FROM auth_attempts WHERE scope IN (?,?,?) OR (scope LIKE 'web:%' AND substr(scope,-length(?))=?)").bind('password:'+username,'cashier:'+username,'web:account:'+username,suffix,suffix));
  }
  if(deleting){
    const counterpart=source==='users'?oldCashier:oldUser,other=source==='users'?'cashiers':'users';
    if(counterpart?.deleted_at){
      statements.push(env.DB.prepare("UPDATE "+other+" SET password_hash="+(other==='users'?"NULL":"'retired'")+",banned=1,auth_version=auth_version+1 WHERE id=? AND deleted_at IS NOT NULL").bind(counterpart.id));
      revoke(other,counterpart.id);
    }
  }
  if(converting&&targetOld)revoke(target,targetId);
  statements.push(env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,at,detail) VALUES(?,?,?,?,?)").bind(crypto.randomUUID(),deleting?'accountDeleted':!old?'accountCreated':old.role!==role?'accountRoleChanged':password!==undefined?'clientPassword':'accountRights',admin.id,t,username+(deleting?'':old&&old.role!==role?' '+old.role+' -> '+role:'')));
  statements.push(env.DB.prepare('DELETE FROM account_transition_guard'));
  try{await env.DB.batch(statements);}catch{return fail(409,'conflict','Account changed or limit reached; retry');}
  for(const pc of activePcs?.results??[])await sendPush(env,pc.pc_id,'userRevoked',{userId:liveUser!.id,reason:'passwordReset'}).catch(()=>{});
  return json({id:targetId,username,role:deleting?old!.role:role,deleted:deleting});
}

type DesktopPin={pin_hash:string|null;version:number;updated_at:string|null};
const desktopPinPath='/api/v1/admin/desktop-exit-pin';
const desktopPinStatus=(row:DesktopPin)=>({enabled:!!row.pin_hash,updatedAt:row.updated_at});
async function desktopPinRow(env:Env):Promise<DesktopPin>{
  const row=await env.DB.prepare('SELECT pin_hash,version,updated_at FROM desktop_exit_pin WHERE id=1').first<DesktopPin>();
  if(!row)return fail(503,'unavailable','Desktop PIN configuration unavailable');
  return row;
}
async function manageDesktopPin(req:Request,env:Env):Promise<Response>{
  const admin=await requireAdmin(req,env);
  if(req.method==='GET')return json(desktopPinStatus(await desktopPinRow(env)));
  if(req.method!=='PUT'&&req.method!=='DELETE')return fail(405,'methodNotAllowed','Method not allowed');
  const body=await readJson<Record<string,unknown>>(req,1024),password=body.password,pin=body.pin;
  if(typeof password!=='string'||!password||password.length>64)return fail(400,'validation','Administrator password required');
  if(req.method==='PUT'&&(typeof pin!=='string'||!/^[0-9]{5}$/.test(pin)))return fail(400,'validation','Enter five digits');
  // Fresh reauthentication is isolated from everyday console/device login attempts.
  const scope='desktop-pin-config:'+admin.id;
  try{await attempt(req,env,scope);}catch(e){if(e instanceof HttpError&&(e.status===401||e.status===429))return denied('invalidCredentials','Reauthentication temporarily unavailable');throw e;}
  if(!await runPassword(env,admin.password_hash,password))return denied('invalidCredentials','Administrator password incorrect');
  const hash=req.method==='PUT'?await encodePassword(env,pin as string):null;
  const at=now(),tokenHash=await sha256(bearer(req)),updateId=crypto.randomUUID();
  // The signed-in administrator's current credential version and exact live token must still exist.
  const valid="EXISTS(SELECT 1 FROM users u JOIN admin_tokens t ON t.user_id=u.id AND t.auth_version=u.auth_version WHERE u.id=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND u.auth_version=? AND u.password_hash=? AND t.token_hash=? AND t.created_at>? AND t.last_used_at>?)";
  const results=await env.DB.batch<DesktopPin>([
    env.DB.prepare("UPDATE desktop_exit_pin SET pin_hash=?,version=version+1,updated_at=?,updated_by=?,update_id=? WHERE id=1 AND "+valid+" RETURNING pin_hash,version,updated_at").bind(hash,at,admin.id,updateId,admin.id,admin.auth_version,admin.password_hash,tokenHash,...consoleSessionCutoffs(bearer(req),applicationLogin(env),false)),
    env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM desktop_exit_pin WHERE id=1 AND update_id=?)").bind(crypto.randomUUID(),hash?'desktopPinEnabled':'desktopPinDisabled',admin.id,at,updateId)
  ]);
  const row=results[0]?.results[0];
  if(!row)return denied('invalidCredentials','Administrator authorization changed');
  await success(env,scope);
  return json(desktopPinStatus(row));
}
type PinReservation={scope:string;window:number};
async function reservePinAttempt(env:Env,scope:string,max:number,windowMs:number):Promise<PinReservation>{
  const t=Date.now(),floor=t-windowMs;
  // Reserve before doing expensive KDF. A concurrent guess cannot bypass either cap.
  const row=await env.DB.prepare('INSERT INTO auth_attempts(scope,window_at,attempts) VALUES (?,?,1) ON CONFLICT(scope) DO UPDATE SET attempts=CASE WHEN window_at<=? THEN 1 ELSE attempts+1 END,window_at=CASE WHEN window_at<=? THEN excluded.window_at ELSE window_at END WHERE attempts<? OR window_at<=? RETURNING window_at').bind(scope,t,floor,floor,max,floor).first<{window_at:number}>();
  if(!row)return fail(429,'rateLimited','Too many desktop PIN attempts');
  return {scope,window:row.window_at};
}
async function releasePinAttempt(env:Env,slot:PinReservation){
  // A success releases only its own reservation, never other failed attempts or a newer window.
  await env.DB.prepare('UPDATE auth_attempts SET attempts=attempts-1 WHERE scope=? AND window_at=? AND attempts>0').bind(slot.scope,slot.window).run();
}
async function verifyDesktopPin(req:Request,env:Env):Promise<Response>{
  const d=await requireDeviceToken(bearer(req),env);
  if(d.number<1||d.number>5||d.maintenance||!d.token_expires_at||d.token_expires_at<=now())return denied('desktopExitDevice');
  await signature(req,d,env,true);
  const body=await readJson<Record<string,unknown>>(req,1024);
  if(body.purpose!=='desktop-exit'||typeof body.sessionId!=='string'||!body.sessionId||body.sessionId.length>128)return denied('desktopExitPurpose');
  const player=await requirePlayer(req,env,d);
  if(player.session_id!==body.sessionId)return denied('desktopExitSession');
  const live="EXISTS(SELECT 1 FROM devices d JOIN sessions s ON s.pc_id=d.id JOIN user_tokens t ON t.session_id=s.id AND t.pc_id=d.id AND t.user_id=s.user_id JOIN users u ON u.id=s.user_id WHERE d.id=? AND d.approved=1 AND d.deleted_at IS NULL AND d.maintenance=0 AND d.number BETWEEN 1 AND 5 AND d.credentials_version=? AND d.signing_secret IS NOT NULL AND s.id=? AND s.ended_at IS NULL AND t.token_hash=? AND t.auth_version=u.auth_version AND t.expires_at>? AND u.id=? AND u.auth_version=? AND u.banned=0 AND u.deleted_at IS NULL AND u.role IN ('admin','member'))";
  const bindings=(at:string)=>[d.id,d.credentials_version,player.session_id,player.token_hash,at,player.id,player.auth_version];
  const current=await env.DB.prepare('SELECT 1 AS ok WHERE '+live).bind(...bindings(now())).first<{ok:number}>();
  if(!current)return unauthorized('userToken','invalid');
  const row=await desktopPinRow(env);
  if(!row.pin_hash)return denied('desktopPinDisabled');
  const pin=body.pin;
  if(typeof pin!=='string'||!/^[0-9]{5}$/.test(pin))return fail(400,'validation','Enter five digits');
  const deviceSlot=await reservePinAttempt(env,'desktop-pin:device:'+d.id,3,15*60000);
  const globalSlot=await reservePinAttempt(env,'desktop-pin:global',5,30*60000);
  if(!await runPassword(env,row.pin_hash,pin)){
    await env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,pc_id,at) VALUES(?,'desktopPinDenied',?,?,?)").bind(crypto.randomUUID(),player.id,d.id,now()).run();
    return unauthorized('invalidPin');
  }
  const at=now();
  if(d.token_expires_at<=at)return unauthorized('expired');
  // Configuration and exact device/session/token must still be current after the KDF. No reusable
  // authorization artifact or admin token is issued. Audit records only the purpose and principal.
  const result=await env.DB.prepare("INSERT INTO auth_events(id,kind,user_id,pc_id,at) SELECT ?,'desktopPinVerified',?,?,? WHERE "+live+" AND EXISTS(SELECT 1 FROM desktop_exit_pin WHERE id=1 AND version=? AND pin_hash=?)").bind(crypto.randomUUID(),player.id,d.id,at,...bindings(at),row.version,row.pin_hash).run();
  if(!result.meta.changes)return unauthorized('revoked');
  await releasePinAttempt(env,deviceSlot);await releasePinAttempt(env,globalSlot);
  return json({verified:true});
}

export async function handleAuth(req:Request,env:Env):Promise<Response|null>{
  const path=new URL(req.url).pathname, method=req.method;
  if(path===desktopPinPath)return manageDesktopPin(req,env);
  if(method==='POST'&&path==='/api/v1/auth/desktop-exit-verify')return verifyDesktopPin(req,env);
  if(path===enrollmentPath||path.startsWith(enrollmentPath+'/'))return enrollmentAdmin(req,env,path);
  if(method==='POST'&&path==='/api/v1/agents/register') return register(req,env);
  if(method==='POST'&&path==='/api/v1/agents/refresh') return refresh(req,env);
  if(method==='POST'&&path==='/api/v1/auth/login') return playerLogin(req,env);
  if(method==='POST'&&path==='/api/v1/auth/logout') return logoutPlayer(req,env);
  if(method==='POST'&&path==='/api/v1/auth/admin-verify'){
    await requireDevice(req,env);const b=await readJson<Record<string,unknown>>(req);
    await verifyPrivateAdmin(req,env,b.username,b.password);return json({verified:true});
  }
  if(method==='POST'&&path==='/api/v1/admin/private-login'){
    return loginConsole(req,env);
  }
  if(path==='/api/v1/admin/private-bootstrap'){
    if(bearer(req).startsWith('pcash_'))return denied('ownerOnly');
    if(applicationLogin(env)||cashiersEnabled(env)){if(method==='GET')return json({required:false});return denied('bootstrapDisabled');}
    const old=await env.DB.prepare("SELECT * FROM users WHERE username='admin'").first<User>();
    const required=!old?.password_hash;
    if(method==='GET')return json({required});
    if(method==='POST'){
      if(!required||old?.deleted_at||old?.banned||!env.OWNER_PIN_HASH)return denied('bootstrapDisabled');
      const b=await readJson<Record<string,unknown>>(req),password=text(b.password,64);
      await attempt(req,env,'bootstrap');
      if(!await runPassword(env,env.OWNER_PIN_HASH,text(b.ownerPin,128)))return unauthorized('badCredentials');
      const id=old?.id??crypto.randomUUID(),hash=await encodePassword(env,password);
      const result=await env.DB.prepare(`INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,'admin','admin',?,'admin')
        ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,auth_version=users.auth_version+1 WHERE users.password_hash IS NULL AND banned=0 AND deleted_at IS NULL`).bind(id,hash).run();
      if(!result.meta.changes)return denied('bootstrapDisabled');
      const u=await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first<User>();
      if(!allowed(u,env))return unauthorized('invalid');await success(env,'bootstrap');
      return issueAdmin(env,u);
    }
  }
  if(path==='/api/v1/admin/private-accounts'){
    const admin=await requireAdmin(req,env);
    if(privateFeatures(env)||cashiersEnabled(env)||flexibleAccounts(env))return homeAccounts(req,env,admin);
    if(method==='GET'){
      const r=await env.DB.prepare('SELECT * FROM users WHERE deleted_at IS NULL').all<User>();
      return json({items:names.map(username=>{const u=r.results.find(v=>v.username===username);return{id:u?.id??null,username,role:username==='admin'?'admin':'member',exists:!!u,passwordSet:!!u?.password_hash};})});
    }
    if(method==='POST'){
      const b=await readJson<Record<string,unknown>>(req),username=norm(b.username),password=text(b.password,64);
      if(!names.includes(username as typeof names[number]))fail(400,'validation','Invalid private account or password');
      const role=username==='admin'?'admin':'member',hash=await encodePassword(env,password),id=crypto.randomUUID(),t=now();
      const result=await env.DB.batch([
        env.DB.prepare(`INSERT INTO users(id,username,role,password_hash,display_name)
        SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM users WHERE id=? AND auth_version=? AND role='admin' AND banned=0 AND deleted_at IS NULL)
        ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,auth_version=users.auth_version+1 WHERE deleted_at IS NULL`)
          .bind(id,username,role,hash,username,admin.id,admin.auth_version),
        env.DB.prepare('DELETE FROM user_tokens WHERE user_id=(SELECT id FROM users WHERE username=? AND password_hash=?)').bind(username,hash),
        env.DB.prepare('DELETE FROM admin_tokens WHERE user_id=(SELECT id FROM users WHERE username=? AND password_hash=?)').bind(username,hash),
        env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,at,detail) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),'clientPassword',admin.id,t,username)
      ]);
      if(!result[0]!.meta.changes) return denied('accountConflict');
      const u=await env.DB.prepare('SELECT * FROM users WHERE username=? AND archived_username IS NULL').bind(username).first<User>();
      const active=await env.DB.prepare('SELECT pc_id FROM sessions WHERE user_id=? AND ended_at IS NULL').bind(u!.id).all<{pc_id:string}>();
      for(const pc of active.results) await sendPush(env,pc.pc_id,'userRevoked',{userId:u!.id,reason:'passwordReset'});
      return json({id:u!.id,username,role});
    }
  }
  if(path==='/api/v1/admin/me'&&method==='GET')return json({staff:staff(await requireOperator(req,env)),shift:null});
  if(path==='/api/v1/admin/logout'&&method==='POST'){
    const u=await requireOperator(req,env);await env.DB.batch([
      env.DB.prepare(u.role==='cashier'?'DELETE FROM cashier_tokens WHERE token_hash=?':'DELETE FROM admin_tokens WHERE token_hash=?').bind(await sha256(bearer(req))),
      env.DB.prepare(u.role==='cashier'?'INSERT INTO auth_events(id,kind,cashier_id,at) VALUES(?,?,?,?)':'INSERT INTO auth_events(id,kind,user_id,at) VALUES(?,?,?,?)').bind(crypto.randomUUID(),'privateAdminLogout',u.id,now())
    ]);return new Response(null,{status:204});
  }
  if(['/api/v1/auth/guest','/api/v1/auth/register','/api/v1/admin/login'].includes(path)||path.startsWith('/api/v1/auth/qr/'))return denied('privateClub');
  return null;
}
