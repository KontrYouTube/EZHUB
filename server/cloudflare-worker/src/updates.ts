import type { Env } from './env';
import { requireAdmin,requireDevice,sha256,type User,type Device } from './auth';
import { HttpError,json,readJson } from './http';

const ADMIN='/api/v1/admin/update-releases',DEVICE='/api/v1/releases';
const CHUNK=4*1024*1024,MAX_RELEASE=128*1024*1024,MAX_TOTAL=2*MAX_RELEASE,MAX_COUNT=2;
const now=()=>new Date().toISOString(),iso=(ms:number)=>new Date(ms).toISOString();
const fail=(status:number,code:string,message:string,details?:unknown):never=>{throw new HttpError(status,code,message,details);};
const bad=(message:string)=>fail(400,'validation',message),conflict=(message:string)=>fail(409,'conflict',message);
const unavailable=()=>fail(503,'unavailable','Release storage or publishing trust key is unavailable');
const installEnabled=(env:Env)=>env.UPDATE_INSTALL_ENABLED==='1';
const rollbackPending=()=>conflict('Installation disabled: rollback verification pending');
const hex=/^[a-f0-9]{64}$/,uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const activeStates="('queued','downloading','staged','waiting','applying')";
const errorCodes=new Set(['downloadFailed','manifestInvalid','signatureInvalid','hashMismatch','storageUnavailable','installerUnavailable','applyFailed','rollbackFailed','versionMismatch','canceled','networkError','unknown']);
type Release={id:string;version:string;version_order:number;size:number;sha256:string;release_notes:string;published_at:string;expires_at:string;publisher_key_id:string;signed_manifest:string;manifest_signature:string;package_signature:string;chunk_count:number;status:'draft'|'ready'|'deleting'|'retired';created_by:string;created_at:string;updated_at:string;transition_id:string|null};
type Chunk={release_id:string;idx:number;size:number;sha256:string;uploaded_at:string|null;upload_nonce:string|null;upload_until:string|null};
type TargetState='queued'|'downloading'|'staged'|'waiting'|'applying'|'verified'|'failed'|'canceled';
type Target={release_id:string;pc_id:string;number:number;credential_version:number;state:TargetState;apply_authorized:number;updated_at:string;installed_agent_version:string|null;installed_shell_version:string|null;error_code:string|null};
type Manifest={schema:1;version:string;component:'agent';channel:'stable';size:number;sha256:string;packageSignature:string;chunkSize:number;chunkSha256:string[];publishedAt:string;expiresAt:string;publisherKeyId:string;releaseNotes:string};
type Trust={key:CryptoKey;id:string;signatureBytes:number;minClientVersion:number;secondary:boolean};
type TrustSet={primary:Trust;keys:Trust[]};
type SignedManifest={data:Manifest;id:string;versionOrder:number;encoded:string;signature:string;published:string;expires:string};

const object=(x:unknown):Record<string,unknown>=>{if(!x||typeof x!=='object'||Array.isArray(x))return bad('Object required');return x as Record<string,unknown>;};
function exact(o:Record<string,unknown>,keys:string[]){if(Object.keys(o).some(k=>!keys.includes(k)))bad('Unknown field');}
function versionOrder(value:unknown):number|null{
 if(typeof value!=='string'||! /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/.test(value))return null;
 const [a,b,c]=value.split('.').map(Number);if(a!>255||b!>255||c!>65535)return null;return a!*65536*65536+b!*65536+c!;
}
function decodeB64(value:unknown,cap:number):Uint8Array{
 if(typeof value!=='string'||!value||value.length>Math.ceil(cap/3)*4||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))return bad('Invalid base64');
 try{const b=Uint8Array.from(atob(value),c=>c.charCodeAt(0));if(b.length>cap||btoa(String.fromCharCode(...b))!==value)return bad('Invalid base64');return b;}catch{return bad('Invalid base64');}
}
function arrayBuffer(b:Uint8Array):ArrayBuffer{return b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength) as ArrayBuffer;}
const digest=(b:Uint8Array)=>sha256(arrayBuffer(b));
async function readTrust(pem:string|undefined,secondary:boolean):Promise<Trust|null>{
 if(!pem)return null;
 try{
  const m=/^\s*-----BEGIN PUBLIC KEY-----([\s\S]+?)-----END PUBLIC KEY-----\s*$/.exec(pem);
  if(!m)return null;
  const raw=Uint8Array.from(atob(m[1]!.replace(/\s/g,'')),x=>x.charCodeAt(0));
  const key=await crypto.subtle.importKey('spki',arrayBuffer(raw),{name:'RSA-PSS',hash:'SHA-256'},false,['verify']);
  const bits=(key.algorithm as {modulusLength:number}).modulusLength;
  if(bits<3072||bits>4096)return null;
  return {key,id:await digest(raw),signatureBytes:bits/8,minClientVersion:versionOrder(secondary?'1.0.49':'1.0.42')!,secondary};
 }catch{return null;}
}
async function trust(env:Env):Promise<TrustSet|null>{
 const primary=await readTrust(env.UPDATE_PUBLIC_KEY,false);if(!primary)return null;
 const secondary=await readTrust(env.UPDATE_SECONDARY_PUBLIC_KEY,true);
 // Only Cloudflare's independently configured exact public pin can enable the second publisher.
 const keys=[primary];
 if(secondary&&hex.test(env.UPDATE_SECONDARY_KEY_ID??'')&&secondary.id===env.UPDATE_SECONDARY_KEY_ID&&secondary.id!==primary.id)keys.push(secondary);
 return {primary,keys};
}
function eligibleKeys(t:TrustSet,d:Device):Trust[]{
 const a=versionOrder(d.agent_version),s=versionOrder(d.shell_version);
 return a===null||s===null?[]:t.keys.filter(k=>a>=k.minClientVersion&&s>=k.minClientVersion);
}
async function decodeManifest(req:Request,trusts:TrustSet):Promise<SignedManifest>{
 const input=object(await readJson(req,32_768));exact(input,['signedManifest','manifestSignature']);
 const raw=decodeB64(input.signedManifest,16_384),sig=decodeB64(input.manifestSignature,1024);
 let t:Trust|undefined;
 for(const candidate of trusts.keys){
  if(sig.length===candidate.signatureBytes&&await crypto.subtle.verify({name:'RSA-PSS',saltLength:32},candidate.key,arrayBuffer(sig),arrayBuffer(raw))){t=candidate;break;}
 }
 if(!t)return fail(403,'forbidden','Manifest publisher signature invalid');
 let m:Record<string,unknown>;try{m=object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw)));}catch{return bad('Invalid signed manifest JSON');}
 exact(m,['schema','version','component','channel','size','sha256','packageSignature','chunkSize','chunkSha256','publishedAt','expiresAt','publisherKeyId','releaseNotes']);
 const v=versionOrder(m.version);
 if(m.schema!==1||m.component!=='agent'||m.channel!=='stable'||(v===null||v<=t.minClientVersion)||m.publisherKeyId!==t.id||m.chunkSize!==CHUNK||typeof m.size!=='number'||!Number.isInteger(m.size)||m.size<1||m.size>MAX_RELEASE||typeof m.sha256!=='string'||!hex.test(m.sha256))return bad('Invalid signed MSI manifest');
 if(typeof m.releaseNotes!=='string'||m.releaseNotes.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(m.releaseNotes))return bad('Invalid release notes');
 if(typeof m.publishedAt!=='string'||typeof m.expiresAt!=='string'||!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(m.publishedAt.replace(/\+00:00$/,'Z'))||!/^\d{4}-\d{2}-\d{2}T.*Z$/.test(m.expiresAt.replace(/\+00:00$/,'Z')))return bad('Manifest dates must be UTC');
 const published=Date.parse(m.publishedAt),expires=Date.parse(m.expiresAt),clock=Date.now();
 if(!Number.isFinite(published)||!Number.isFinite(expires)||published>clock+300000||expires<=clock||expires<=published||expires-published>90*86400000)return bad('Manifest publication or expiry invalid');
 if(decodeB64(m.packageSignature,1024).length!==t.signatureBytes)return bad('Invalid package signature length');
 const count=Math.ceil(m.size/CHUNK);
 if(!Array.isArray(m.chunkSha256)||m.chunkSha256.length!==count||m.chunkSha256.some(x=>typeof x!=='string'||!hex.test(x)))return bad('Invalid chunk digests');
 return {data:m as Manifest,id:await digest(raw),versionOrder:v,encoded:input.signedManifest as string,signature:input.manifestSignature as string,published:iso(published),expires:iso(expires)};
}
function keyFor(c:Chunk){return 'ezhub-release-v1/'+c.release_id+'/'+c.idx+'-'+c.sha256;}
const releaseRow=(env:Env,id:string)=>env.DB.prepare('SELECT * FROM update_releases WHERE id=?').bind(id).first<Release>();
const targetRows=(env:Env,id:string)=>env.DB.prepare('SELECT t.*,d.number FROM update_targets t JOIN devices d ON d.id=t.pc_id WHERE release_id=? ORDER BY d.number').bind(id).all<Target>();
const chunksRows=(env:Env,id:string)=>env.DB.prepare('SELECT * FROM update_chunks WHERE release_id=? ORDER BY idx').bind(id).all<Chunk>();
function item(r:Release,chunks:Chunk[],targets:Target[]){return {id:r.id,version:r.version,size:r.size,sha256:r.sha256,releaseNotes:r.release_notes,publishedAt:r.published_at,expiresAt:r.expires_at,status:r.status,chunkCount:r.chunk_count,uploadedChunks:chunks.filter(c=>!!c.uploaded_at).map(c=>c.idx),targets:targets.map(t=>({pcId:t.pc_id,number:t.number,state:t.state,applyAuthorized:!!t.apply_authorized,updatedAt:t.updated_at,installedAgentVersion:t.installed_agent_version,installedShellVersion:t.installed_shell_version,errorCode:t.error_code}))};}
async function oneItem(env:Env,id:string){const r=await releaseRow(env,id);if(!r)return fail(404,'notFound','Release not found');const [c,t]=await Promise.all([chunksRows(env,id),targetRows(env,id)]);return item(r,c.results,t.results);}
const adminGuard="EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=?)";
const adminArgs=async(req:Request,a:User)=>[a.id,a.auth_version,await sha256((req.headers.get('Authorization')??'').replace(/^Bearer /i,''))] as const;
function audit(env:Env,a:User,kind:string,id:string,pcId:string|null=null){return env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at,detail) VALUES(?,?,?,?,?,?)').bind(crypto.randomUUID(),kind,a.id,pcId,now(),id);}
async function guardBatch(env:Env,stmts:D1PreparedStatement[],error='Release changed or limit reached'){
 try{await env.DB.batch(stmts);}catch{return conflict(error);}
}
function check(env:Env,expr:string,values:unknown[]){return env.DB.prepare('INSERT INTO update_release_guard(ok) SELECT CASE WHEN '+expr+' THEN 1 ELSE 0 END').bind(...values);}
const clear=(env:Env)=>env.DB.prepare('DELETE FROM update_release_guard');

// One additional temporary slot only when both trusted publisher paths need a latest-ready package.
// It disappears again after retiring the obsolete same-publisher payload; the hard cap remains 384 MiB.
async function storageLimit(env:Env,t:TrustSet):Promise<number>{
 if(env.UPDATE_RETENTION_ENABLED!=='1'||t.keys.length!==2)return MAX_COUNT;
 const row=await env.DB.prepare("SELECT COUNT(DISTINCT publisher_key_id) n FROM update_releases WHERE status='ready' AND expires_at>? AND publisher_key_id IN (?,?)").bind(now(),t.keys[0]!.id,t.keys[1]!.id).first<{n:number}>();
 return row?.n===2?3:MAX_COUNT;
}
// Automatic cleanup is a bounded, idempotent administrative maintenance job. Never changes installer authority.
export async function maintainReleaseStorage(env:Env,knownTrust?:TrustSet):Promise<void>{
 if(env.SURFACE!=='admin'||env.UPDATE_RETENTION_ENABLED!=='1'||!env.UPDATE_KV)return;
 const t=knownTrust??await trust(env);if(!t)return;
 const at=now();
 // A manually applied staged release can be reconciled only from a fresh authenticated heartbeat of the
 // same approved device/credential generation with BOTH installed components reporting the exact version.
 await env.DB.prepare("UPDATE update_targets SET state='verified',apply_authorized=0,installed_agent_version=(SELECT version FROM update_releases WHERE id=release_id),installed_shell_version=(SELECT version FROM update_releases WHERE id=release_id),error_code=NULL,updated_at=? WHERE state IN ('staged','waiting') AND EXISTS(SELECT 1 FROM devices d JOIN update_releases r ON r.id=update_targets.release_id WHERE d.id=update_targets.pc_id AND d.approved=1 AND d.deleted_at IS NULL AND d.credentials_version=update_targets.credential_version AND d.agent_version=r.version AND d.shell_version=r.version AND julianday(d.last_seen_at)>=julianday(update_targets.updated_at))").bind(at).run();
 const keys=t.keys.map(k=>k.id),marks=keys.map(()=>'?').join(',');
 // The latest unexpired READY release for EACH trusted publisher remains available to compatible PCs.
 // Only expired uploads, explicit incomplete deletions, or superseded ready packages are eligible.
 const eligible="(r.status='deleting' OR (r.status='draft' AND r.expires_at<=?) OR (r.status='ready' AND r.publisher_key_id IN ("+marks+") AND (r.expires_at<=? OR EXISTS(SELECT 1 FROM update_releases n WHERE n.status='ready' AND n.publisher_key_id=r.publisher_key_id AND n.version_order>r.version_order AND n.expires_at>?))))";
 const idle=" AND NOT EXISTS(SELECT 1 FROM update_targets x WHERE x.release_id=r.id AND x.state IN "+activeStates+") AND NOT EXISTS(SELECT 1 FROM update_chunks c WHERE c.release_id=r.id AND c.upload_nonce IS NOT NULL AND c.upload_until>?)";
 const args=[at,...keys,at,at,at];
 const r=await env.DB.prepare("SELECT r.* FROM update_releases r WHERE "+eligible+idle+" ORDER BY CASE r.status WHEN 'deleting' THEN 0 ELSE 1 END,r.version_order LIMIT 1").bind(...args).first<Release>();
 if(!r||!hex.test(r.id))return;
 const marker=crypto.randomUUID(),claim=await env.DB.prepare("UPDATE update_releases AS r SET status='deleting',updated_at=?,transition_id=? WHERE r.id=? AND "+eligible+idle).bind(at,marker,r.id,...args).run();
 if(!claim.meta.changes)return;
 const cs=(await chunksRows(env,r.id)).results;
 if(cs.length!==r.chunk_count||cs.length>32||cs.some((c,i)=>c.release_id!==r.id||c.idx!==i||!hex.test(c.sha256)))return;
 // One release per invocation (at most 32 KV deletes) to stay below free Worker subrequest limits.
 try{for(const c of cs)await env.UPDATE_KV.delete(keyFor(c));}catch{return;}
 // The deleting state is not downloadable. If interrupted, future maintenance retries idempotently.
 const changed=await env.DB.prepare("UPDATE update_releases SET status='retired',updated_at=? WHERE id=? AND status='deleting' AND transition_id=?").bind(now(),r.id,marker).run();
 if(changed.meta.changes){
  await env.DB.batch([env.DB.prepare('UPDATE update_chunks SET uploaded_at=NULL,upload_nonce=NULL,upload_until=NULL WHERE release_id=?').bind(r.id),env.DB.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at,detail) VALUES(?,?,NULL,NULL,?,?)').bind(crypto.randomUUID(),'updateReleaseAutoRetired',now(),r.id)]);
 }
}
async function listReleases(env:Env,t:TrustSet|null){
 // During rolling migration, an unbound optional feature must not query tables that may not exist yet.
 if(!env.UPDATE_KV||!t)return json({enabled:false,canApply:false,chunkSize:CHUNK,maxReleaseBytes:MAX_RELEASE,maxReleases:MAX_COUNT,maxTotalBytes:MAX_TOTAL,items:[]});
 const limit=await storageLimit(env,t);
 const rs=(await env.DB.prepare("SELECT * FROM update_releases ORDER BY CASE status WHEN 'retired' THEN 1 ELSE 0 END,created_at DESC LIMIT 10").all<Release>()).results;
 const ids=rs.map(r=>r.id);
 let cs:Chunk[]=[],ts:Target[]=[];
 if(ids.length){const args=ids.map(()=>'?').join(',');[cs,ts]=await Promise.all([
   env.DB.prepare('SELECT * FROM update_chunks WHERE release_id IN ('+args+') ORDER BY idx').bind(...ids).all<Chunk>().then(r=>r.results),
   env.DB.prepare('SELECT t.*,d.number FROM update_targets t JOIN devices d ON d.id=t.pc_id WHERE release_id IN ('+args+') ORDER BY d.number').bind(...ids).all<Target>().then(r=>r.results)]);}
 return json({enabled:!!env.UPDATE_KV&&!!t,canApply:!!env.UPDATE_KV&&!!t&&installEnabled(env),chunkSize:CHUNK,maxReleaseBytes:MAX_RELEASE,maxReleases:limit,maxTotalBytes:limit*MAX_RELEASE,items:rs.map(r=>item(r,cs.filter(c=>c.release_id===r.id),ts.filter(x=>x.release_id===r.id)))});
}
async function createRelease(req:Request,env:Env,a:User,t:TrustSet){
 const signed=await decodeManifest(req,t),m=signed.data,at=now(),marker=crypto.randomUUID(),args=await adminArgs(req,a),count=m.chunkSha256.length;
 const old=await releaseRow(env,signed.id);
 if(old){if(old.status==='retired'||old.status==='deleting')return conflict('Release was retired');return json({item:await oneItem(env,old.id)});}
 await maintainReleaseStorage(env,t);
 const limit=await storageLimit(env,t);
 const stmts=[env.DB.prepare("INSERT INTO update_releases(id,version,version_order,size,sha256,release_notes,published_at,expires_at,publisher_key_id,signed_manifest,manifest_signature,package_signature,chunk_count,status,created_by,created_at,updated_at,transition_id) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?,?,? WHERE "+adminGuard+" AND (SELECT COUNT(*) FROM update_releases WHERE status<>'retired')<? AND (SELECT COALESCE(SUM(size),0) FROM update_releases WHERE status<>'retired')+?<=? AND NOT EXISTS(SELECT 1 FROM update_releases WHERE version_order>=?)").bind(signed.id,m.version,signed.versionOrder,m.size,m.sha256,m.releaseNotes,signed.published,signed.expires,m.publisherKeyId,signed.encoded,signed.signature,m.packageSignature,count,a.id,at,at,marker,...args,limit,m.size,limit*MAX_RELEASE,signed.versionOrder),
 check(env,'EXISTS(SELECT 1 FROM update_releases WHERE id=? AND transition_id=?)',[signed.id,marker])];
 for(let i=0;i<count;i++)stmts.push(env.DB.prepare('INSERT INTO update_chunks(release_id,idx,size,sha256) VALUES(?,?,?,?)').bind(signed.id,i,Math.min(CHUNK,m.size-i*CHUNK),m.chunkSha256[i]));
 stmts.push(audit(env,a,'updateReleaseCreated',signed.id),clear(env));
 await guardBatch(env,stmts,'Release version already exists, not newer, or storage quota reached');
 return json({item:await oneItem(env,signed.id)});
}
async function readChunk(req:Request,size:number):Promise<Uint8Array>{
 const contentLength=req.headers.get('content-length');
 if(contentLength!==null&&(!/^\d+$/.test(contentLength)||Number(contentLength)!==size))return bad('Chunk size mismatch');
 if(!req.body||req.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/octet-stream')return bad('Raw chunk required');
 const bytes=new Uint8Array(size),reader=req.body.getReader();let offset=0;
 try{for(;;){const r=await reader.read();if(r.done)break;if(offset+r.value.byteLength>size){await reader.cancel().catch(()=>{});return fail(413,'validation','Chunk exceeds manifest size');}bytes.set(r.value,offset);offset+=r.value.byteLength;}}
 finally{reader.releaseLock();}
 if(offset!==size)return bad('Chunk size mismatch');return bytes;
}
type ChunkMetadata={sha256:string;size:number};
async function kvChunk(env:Env,c:Chunk):Promise<ArrayBuffer|null>{
 const kv=env.UPDATE_KV;if(!kv)return unavailable();
 const out=await kv.getWithMetadata<ChunkMetadata>(keyFor(c),'arrayBuffer');
 return out.value&&out.value.byteLength===c.size&&out.metadata?.sha256===c.sha256&&out.metadata.size===c.size?out.value:null;
}
async function kvVisible(env:Env,c:Chunk):Promise<boolean>{
 const kv=env.UPDATE_KV;if(!kv)return unavailable();
 const out=await kv.getWithMetadata<ChunkMetadata>(keyFor(c),'stream');
 if(!out.value)return false;
 await out.value.cancel().catch(()=>{});
 return out.metadata?.sha256===c.sha256&&out.metadata.size===c.size;
}
async function upload(req:Request,env:Env,a:User,r:Release,index:number,t:Trust){
 if(r.status!=='draft'||r.expires_at<=now()||r.publisher_key_id!==t.id)return conflict('Release is not an active draft');
 const c=await env.DB.prepare('SELECT * FROM update_chunks WHERE release_id=? AND idx=?').bind(r.id,index).first<Chunk>();
 if(!c)return bad('Chunk index outside manifest');
 const bytes=await readChunk(req,c.size);
 if(await digest(bytes)!==c.sha256)return bad('Chunk does not match signed digest');
 if(c.uploaded_at&&await kvChunk(env,c))return json({index,uploaded:true});
 const at=now(),nonce=crypto.randomUUID(),args=await adminArgs(req,a);
 const claim=await env.DB.prepare("UPDATE update_chunks SET upload_nonce=?,upload_until=?,uploaded_at=NULL WHERE release_id=? AND idx=? AND uploaded_at IS ? AND (upload_nonce IS NULL OR upload_until<=?) AND EXISTS(SELECT 1 FROM update_releases r WHERE r.id=release_id AND r.status='draft' AND r.expires_at>? AND r.publisher_key_id=?) AND "+adminGuard).bind(nonce,iso(Date.now()+5*60000),r.id,index,c.uploaded_at,at,at,t.id,...args).run();
 if(!claim.meta.changes)return conflict('Chunk upload already in progress or release changed');
 try{
   await env.UPDATE_KV!.put(keyFor(c),arrayBuffer(bytes),{metadata:{sha256:c.sha256,size:c.size}});
   const mark=await env.DB.prepare("UPDATE update_chunks SET uploaded_at=?,upload_nonce=NULL,upload_until=NULL WHERE release_id=? AND idx=? AND upload_nonce=? AND EXISTS(SELECT 1 FROM update_releases r WHERE r.id=release_id AND r.status='draft')").bind(now(),r.id,index,nonce).run();
   if(!mark.meta.changes)return conflict('Chunk reservation lost');
 }catch(e){await env.DB.prepare('UPDATE update_chunks SET upload_nonce=NULL,upload_until=NULL WHERE release_id=? AND idx=? AND upload_nonce=?').bind(r.id,index,nonce).run().catch(()=>{});if(e instanceof HttpError)throw e;return fail(503,'unavailable','Chunk storage temporarily unavailable');}
 return json({index,uploaded:true});
}
async function finalize(req:Request,env:Env,a:User,r:Release,t:Trust){
 if(r.status==='ready')return json({item:await oneItem(env,r.id)});
 if(r.status!=='draft'||r.expires_at<=now()||r.publisher_key_id!==t.id)return conflict('Release is not an active draft');
 const cs=(await chunksRows(env,r.id)).results;
 if(cs.length!==r.chunk_count||cs.some(c=>!c.uploaded_at||c.upload_nonce))return conflict('Upload all chunks before finalizing');
 // Read one bounded chunk at a time. KV cross-region visibility can lag; never mark ready until every
 // immutable hash-addressed object is present with its verified upload metadata.
 for(const c of cs)if(!await kvVisible(env,c))return fail(503,'unavailable','Chunk storage not visible yet; retry finalization');
 const marker=crypto.randomUUID(),args=await adminArgs(req,a),at=now();
 await guardBatch(env,[env.DB.prepare("UPDATE update_releases SET status='ready',updated_at=?,transition_id=? WHERE id=? AND status='draft' AND expires_at>? AND publisher_key_id=? AND NOT EXISTS(SELECT 1 FROM update_chunks WHERE release_id=update_releases.id AND (uploaded_at IS NULL OR upload_nonce IS NOT NULL)) AND "+adminGuard).bind(at,marker,r.id,at,t.id,...args),check(env,'EXISTS(SELECT 1 FROM update_releases WHERE id=? AND transition_id=?)',[r.id,marker]),audit(env,a,'updateReleaseReady',r.id),clear(env)]);
 return json({item:await oneItem(env,r.id)});
}
async function targetAction(req:Request,env:Env,a:User,r:Release,action:'targets'|'apply'|'cancel',t:Trust){
 if(action==='apply'&&!installEnabled(env))return rollbackPending();
 const body=object(await readJson(req,4096));exact(body,['pcIds']);const ids=body.pcIds;
 if(!Array.isArray(ids)||ids.length<1||ids.length>5||ids.some(x=>typeof x!=='string'||!uuid.test(x))||new Set(ids).size!==ids.length)return bad('Choose one to five unique PCs');
 const pcIds=ids as string[],at=now(),marker=crypto.randomUUID(),args=await adminArgs(req,a);
 if(r.status!=='ready'||(action!=='cancel'&&(r.expires_at<=at||r.publisher_key_id!==t.id)))return conflict('Release is not ready');
 const stmts:D1PreparedStatement[]=[];
 for(const id of pcIds){
  const d=await env.DB.prepare('SELECT * FROM devices WHERE id=? AND approved=1 AND deleted_at IS NULL AND number BETWEEN 1 AND 5 AND signing_secret IS NOT NULL').bind(id).first<Device>();
  if(!d&&action!=='cancel')return conflict('PC unavailable');
  if(action!=='cancel'&&d&&(versionOrder(d.agent_version)===null||versionOrder(d.shell_version)===null||versionOrder(d.agent_version)!<t.minClientVersion||versionOrder(d.shell_version)!<t.minClientVersion))return conflict('PC has not installed the publisher trust transition');
  if(action==='targets'){
   const current=versionOrder(d!.agent_version),shell=versionOrder(d!.shell_version);if(current===null||current<t.minClientVersion||shell===null||shell<t.minClientVersion||current>=r.version_order||shell>=r.version_order)return conflict('PC needs trusted bootstrap and known older Agent and Shell versions');
   stmts.push(env.DB.prepare("INSERT INTO update_targets(release_id,pc_id,credential_version,state,apply_authorized,updated_at,transition_id) SELECT ?,id,credentials_version,'queued',0,?,? FROM devices WHERE id=? AND approved=1 AND deleted_at IS NULL AND number BETWEEN 1 AND 5 AND signing_secret IS NOT NULL AND credentials_version=? AND agent_version=? AND shell_version=? AND EXISTS(SELECT 1 FROM update_releases WHERE id=? AND status='ready' AND expires_at>? AND publisher_key_id=?) AND NOT EXISTS(SELECT 1 FROM update_targets x WHERE x.pc_id=devices.id AND x.release_id<>? AND x.state IN "+activeStates+") AND "+adminGuard+" ON CONFLICT(release_id,pc_id) DO UPDATE SET state='queued',apply_authorized=0,credential_version=excluded.credential_version,updated_at=excluded.updated_at,transition_id=excluded.transition_id,installed_agent_version=NULL,installed_shell_version=NULL,error_code=NULL WHERE update_targets.state IN ('failed','canceled')").bind(r.id,at,marker,id,d!.credentials_version,d!.agent_version,d!.shell_version,r.id,at,t.id,r.id,...args));
  }else if(action==='apply'){
   stmts.push(env.DB.prepare("UPDATE update_targets SET apply_authorized=1,updated_at=?,transition_id=? WHERE release_id=? AND pc_id=? AND state IN ('staged','waiting') AND credential_version=? AND EXISTS(SELECT 1 FROM devices d WHERE d.id=pc_id AND d.approved=1 AND d.deleted_at IS NULL AND d.credentials_version=update_targets.credential_version) AND EXISTS(SELECT 1 FROM update_releases WHERE id=? AND status='ready' AND expires_at>? AND publisher_key_id=?) AND "+adminGuard).bind(at,marker,r.id,id,d!.credentials_version,r.id,at,t.id,...args));
  }else{
   stmts.push(env.DB.prepare("UPDATE update_targets SET state='canceled',apply_authorized=0,updated_at=?,transition_id=? WHERE release_id=? AND pc_id=? AND state IN ('queued','downloading','staged','waiting','canceled') AND "+adminGuard).bind(at,marker,r.id,id,...args));
  }
  stmts.push(check(env,'EXISTS(SELECT 1 FROM update_targets WHERE release_id=? AND pc_id=? AND transition_id=?)',[r.id,id,marker]));
  stmts.push(audit(env,a,action==='targets'?'updateStagedTarget':action==='apply'?'updateApplyAuthorized':'updateCanceled',r.id,id));
 }
 stmts.push(clear(env));await guardBatch(env,stmts,'PC or release state changed; no targets modified');
 return json({item:await oneItem(env,r.id)});
}
async function retire(req:Request,env:Env,a:User,r:Release){
 if(r.status==='retired')return json({item:await oneItem(env,r.id)});
 const args=await adminArgs(req,a),at=now(),marker=crypto.randomUUID();
 await guardBatch(env,[env.DB.prepare("UPDATE update_releases SET status='deleting',updated_at=?,transition_id=? WHERE id=? AND status IN ('draft','ready','deleting') AND NOT EXISTS(SELECT 1 FROM update_targets WHERE release_id=update_releases.id AND state IN "+activeStates+") AND NOT EXISTS(SELECT 1 FROM update_chunks WHERE release_id=update_releases.id AND upload_nonce IS NOT NULL AND upload_until>?) AND "+adminGuard).bind(at,marker,r.id,at,...args),check(env,'EXISTS(SELECT 1 FROM update_releases WHERE id=? AND transition_id=?)',[r.id,marker]),clear(env)],'Cancel active targets or wait for chunk uploads before deleting');
 const cs=(await chunksRows(env,r.id)).results;
 try{for(const c of cs)await env.UPDATE_KV!.delete(keyFor(c));}catch{return fail(503,'unavailable','Release deletion incomplete; retry');}
 const retiredMarker=crypto.randomUUID();
 await guardBatch(env,[env.DB.prepare("UPDATE update_releases SET status='retired',updated_at=?,transition_id=? WHERE id=? AND status='deleting' AND "+adminGuard).bind(now(),retiredMarker,r.id,...args),check(env,'EXISTS(SELECT 1 FROM update_releases WHERE id=? AND transition_id=?)',[r.id,retiredMarker]),audit(env,a,'updateReleaseRetired',r.id),clear(env)],'Release deletion needs administrator retry');
 return json({item:await oneItem(env,r.id)});
}
async function adminRoute(req:Request,env:Env,path:string){
 const a=await requireAdmin(req,env),t=await trust(env);
 if(path===ADMIN&&req.method==='GET')return listReleases(env,t);
 if(!t||!env.UPDATE_KV)return unavailable();
 if(path===ADMIN&&req.method==='POST')return createRelease(req,env,a,t);
 const m=/^\/api\/v1\/admin\/update-releases\/([a-f0-9]{64})(?:\/(finalize|targets|apply|cancel|chunks\/([0-9]{1,2})))?$/.exec(path);
 if(!m)return fail(404,'notFound','Release route not found');
 const r=await releaseRow(env,m[1]!);if(!r)return fail(404,'notFound','Release not found');
 const op=m[2];
 const publisher=t.keys.find(k=>k.id===r.publisher_key_id);
 if(!publisher&&op!=='cancel'&&req.method!=='DELETE')return conflict('Release publisher is no longer trusted');
 const key=publisher??t.primary;
 if(req.method==='PUT'&&m[3]!==undefined){const idx=Number(m[3]);if(String(idx)!==m[3])return bad('Invalid chunk index');return upload(req,env,a,r,idx,key);}
 if(req.method==='POST'&&op==='finalize')return finalize(req,env,a,r,key);
 if(req.method==='POST'&&(op==='targets'||op==='apply'||op==='cancel'))return targetAction(req,env,a,r,op,key);
 if(req.method==='DELETE'&&!op)return retire(req,env,a,r);
 return fail(405,'methodNotAllowed','Method not allowed');
}
type DeviceRelease=Release&{state:TargetState;apply_authorized:number;credential_version:number;installed_agent_version:string|null;installed_shell_version:string|null;error_code:string|null};
const entitled=async(env:Env,d:Device,id:string|null,t:TrustSet,expiry=true,allStates=false)=>{
 const keys=eligibleKeys(t,d).map(k=>k.id);if(!keys.length)return null;
 const placeholders=keys.map(()=>'?').join(',');
 return env.DB.prepare("SELECT r.*,t.state,t.apply_authorized,t.credential_version,t.installed_agent_version,t.installed_shell_version,t.error_code FROM update_releases r JOIN update_targets t ON t.release_id=r.id JOIN devices d ON d.id=t.pc_id WHERE t.pc_id=? AND t.credential_version=? AND d.credentials_version=t.credential_version AND d.approved=1 AND d.deleted_at IS NULL AND d.number BETWEEN 1 AND 5 AND r.status='ready' AND r.publisher_key_id IN ("+placeholders+") "+(expiry?'AND r.expires_at>? ':'')+(id?'AND r.id=? ':'')+(allStates?"":"AND t.state IN "+activeStates)+" ORDER BY r.version_order DESC LIMIT 1").bind(d.id,d.credentials_version,...keys,...(expiry?[now()]:[]),...(id?[id]:[])).first<DeviceRelease>();
};
async function current(req:Request,env:Env,d:Device,t:TrustSet){
 const params=new URL(req.url).searchParams,current=versionOrder(params.get('current'));
 if(current===null||params.getAll('current').length!==1||[...params.keys()].some(k=>k!=='current'))return bad('Installed version required');
 const r=await entitled(env,d,null,t);
 const agent=versionOrder(d.agent_version),shell=versionOrder(d.shell_version),bootstrap=versionOrder('1.0.42')!;
 if(!r||agent===null||shell===null||agent<bootstrap||shell<bootstrap||r.version_order<=current||r.version_order<=agent||r.version_order<=shell)return new Response(null,{status:204});
 const issuer=t.keys.find(k=>k.id===r.publisher_key_id);
 if(!issuer||current<issuer.minClientVersion)return new Response(null,{status:204});
 const active=await env.DB.prepare('SELECT id FROM sessions WHERE pc_id=? AND ended_at IS NULL').bind(d.id).first();
 const applyAuthorized=installEnabled(env)&&!!r.apply_authorized&&!active&&(r.state==='staged'||r.state==='waiting');
 return json({releaseId:r.id,signedManifest:r.signed_manifest,manifestSignature:r.manifest_signature,applyAuthorized});
}
async function download(env:Env,d:Device,t:TrustSet,id:string,index:number){
 const r=await entitled(env,d,id,t);if(!r||r.state==='applying')return fail(403,'forbidden','Release not assigned to this PC');
 const c=await env.DB.prepare('SELECT * FROM update_chunks WHERE release_id=? AND idx=? AND uploaded_at IS NOT NULL').bind(id,index).first<Chunk>();
 if(!c)return fail(404,'notFound','Chunk not found');
 const bytes=await kvChunk(env,c);
 if(!bytes||await sha256(bytes)!==c.sha256)return fail(503,'unavailable','Verified chunk unavailable; retry');
 const fresh=await entitled(env,d,id,t);if(!fresh||fresh.state==='applying')return fail(403,'forbidden','Release assignment changed');
 return new Response(bytes,{headers:{'content-type':'application/octet-stream','content-length':String(bytes.byteLength)}});
}
async function status(req:Request,env:Env,d:Device,t:TrustSet,id:string){
 const body=object(await readJson(req,2048));exact(body,['state','installedAgentVersion','installedShellVersion','errorCode']);
 const state=body.state as TargetState;
 if(!['downloading','staged','waiting','applying','verified','failed'].includes(state))return bad('Invalid update state');
 const av=body.installedAgentVersion??null,sv=body.installedShellVersion??null,ec=body.errorCode??null;
 if((av!==null&&versionOrder(av)===null)||(sv!==null&&versionOrder(sv)===null)||(ec!==null&&(typeof ec!=='string'||!errorCodes.has(ec)))||(ec!==null&&state!=='failed'))return bad('Invalid status metadata');
 const r=await entitled(env,d,id,t,false,true);
 if(!r)return fail(403,'forbidden','Release not assigned to this PC');
 if((state==='verified'||state==='failed')&&r.state===state&&r.installed_agent_version===av&&r.installed_shell_version===sv&&r.error_code===ec)return new Response(null,{status:204});
 const allowed:Record<string,TargetState[]>={queued:['downloading','staged','failed'],downloading:['downloading','staged','failed'],staged:['staged','waiting','applying','failed'],waiting:['waiting','applying','failed'],applying:['applying','verified','failed']};
 if(!allowed[r.state]?.includes(state))return conflict('Invalid update state transition');
 if(r.expires_at<=now()&&!(r.state==='applying'&&(state==='failed'||state==='verified')))return conflict('Release expired');
 if(state==='verified'&&(av!==r.version||sv!==r.version))return bad('Installed versions must match the signed release');
 const at=now(),marker=crypto.randomUUID();
 const starting=state==='applying';
 if(starting&&!installEnabled(env))return rollbackPending();
 if(starting){const a=versionOrder(d.agent_version),s=versionOrder(d.shell_version);if(a===null||s===null||a<versionOrder('1.0.42')!||s<versionOrder('1.0.42')!||a>=r.version_order||s>=r.version_order)return conflict('Installed versions do not permit update');}
 const idleGuard=starting?" AND apply_authorized=1 AND NOT EXISTS(SELECT 1 FROM sessions WHERE pc_id=update_targets.pc_id AND ended_at IS NULL) AND EXISTS(SELECT 1 FROM devices WHERE id=pc_id AND agent_version=? AND shell_version=?)":"";
 const dateGuard=r.state==='applying'&&(state==='failed'||state==='verified')?'':' AND r.expires_at>?';
 const changed=await env.DB.prepare("UPDATE update_targets SET state=?,installed_agent_version=?,installed_shell_version=?,error_code=?,updated_at=?,transition_id=? WHERE release_id=? AND pc_id=? AND credential_version=? AND state=? AND EXISTS(SELECT 1 FROM devices d WHERE d.id=pc_id AND d.credentials_version=update_targets.credential_version AND d.approved=1 AND d.deleted_at IS NULL AND d.number BETWEEN 1 AND 5) AND EXISTS(SELECT 1 FROM update_releases r WHERE r.id=release_id AND r.status='ready' AND r.publisher_key_id=?"+dateGuard+")"+idleGuard).bind(state,av,sv,ec,at,marker,id,d.id,d.credentials_version,r.state,r.publisher_key_id,...(dateGuard?[at]:[]),...(starting?[d.agent_version,d.shell_version]:[])).run();
 if(!changed.meta.changes)return conflict('Update assignment changed or PC not idle');
 return new Response(null,{status:204});
}
export async function handleUpdates(req:Request,env:Env):Promise<Response|null>{
 const path=new URL(req.url).pathname;
 if(path===ADMIN||path.startsWith(ADMIN+'/'))return adminRoute(req,env,path);
 if(path!==DEVICE+'/current'&&!path.startsWith(DEVICE+'/'))return null;
 const d=await requireDevice(req,env),t=await trust(env);
 if(!t||!env.UPDATE_KV){if(path===DEVICE+'/current')return new Response(null,{status:204});return unavailable();}
 if(path===DEVICE+'/current'&&req.method==='GET')return current(req,env,d,t);
 const m=/^\/api\/v1\/releases\/([a-f0-9]{64})\/(chunks\/([0-9]{1,2})|status)$/.exec(path);
 if(!m)return fail(404,'notFound','Release route not found');
 if(m[3]!==undefined&&req.method==='GET'){const index=Number(m[3]);if(String(index)!==m[3])return bad('Invalid chunk index');return download(env,d,t,m[1]!,index);}
 if(m[2]==='status'&&req.method==='POST')return status(req,env,d,t,m[1]!);
 return fail(405,'methodNotAllowed','Method not allowed');
}
