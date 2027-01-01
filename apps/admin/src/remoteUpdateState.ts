import type { RemoteUpdateRelease,RemoteTargetState } from '@/api';

export const UPDATE_CHUNK_BYTES=4*1024*1024;
export const UPDATE_MAX_BYTES=128*1024*1024;
export const MANIFEST_MAX_BYTES=16*1024;
export const SIGNATURE_MAX_BYTES=8*1024;
export const MIN_REMOTE_AGENT='1.0.42';
export interface PublisherManifest{
 schema:1;version:string;component:'agent';channel:'stable';size:number;sha256:string;packageSignature:string;
 publishedAt:string;expiresAt:string;publisherKeyId:string;chunkSize:number;chunkSha256:string[];releaseNotes:string;
}
const fields=['schema','version','component','channel','size','sha256','packageSignature','publishedAt','expiresAt','publisherKeyId','chunkSize','chunkSha256','releaseNotes'];
const hex=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const hiVersion=(v:unknown):v is string=>typeof v==='string'&&versionParts(v)!==null;
export function validSignature(v:unknown):v is string{
 return typeof v==='string'&&v.length>=512&&v.length<=1368&&v.length%4===0&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v);
}
export function readPublisherManifest(bytes:ArrayBuffer,max=UPDATE_MAX_BYTES,now=Date.now()):PublisherManifest{
 if(bytes.byteLength===0||bytes.byteLength>MANIFEST_MAX_BYTES)throw Error('Размер JSON-манифеста превышает допустимый предел.');
 let raw:unknown;
 try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw Error('Нужен исходный подписательный JSON-манифест от издателя.');}
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Неверный формат манифеста.');
 const m=raw as Record<string,unknown>;
 if(Object.keys(m).length!==fields.length||Object.keys(m).some(k=>!fields.includes(k))||fields.some(k=>!Object.prototype.hasOwnProperty.call(m,k)))throw Error('Манифест должен содержать только поля подписанного релиза, без ключей или ссылок.');
 if(m.schema!==1||m.component!=='agent'||m.channel!=='stable'||!hiVersion(m.version))throw Error('Нужен стабильный MSI-релиз ClubShell с поддерживаемой схемой.');
 if(typeof m.size!=='number'||!Number.isSafeInteger(m.size)||m.size<8||m.size>Math.min(max,UPDATE_MAX_BYTES)||!hex(m.sha256))throw Error('Размер или SHA-256 файла не соответствует формату.');
 if(m.chunkSize!==UPDATE_CHUNK_BYTES||!Array.isArray(m.chunkSha256)||m.chunkSha256.length!==Math.ceil(m.size/UPDATE_CHUNK_BYTES)||m.chunkSha256.some(v=>!hex(v)))throw Error('Неверный размер или контрольные суммы блоков.');
 if(!validSignature(m.packageSignature)||!hex(m.publisherKeyId))throw Error('В манифесте отсутствуют подпись пакета или идентификатор издателя.');
 if(typeof m.publishedAt!=='string'||typeof m.expiresAt!=='string'||!Number.isFinite(Date.parse(m.publishedAt))||!Number.isFinite(Date.parse(m.expiresAt))||Date.parse(m.publishedAt)>=Date.parse(m.expiresAt)||Date.parse(m.expiresAt)<=now)throw Error('Время действия подписанного релиза истекло или указано неверно.');
 if(typeof m.releaseNotes!=='string'||m.releaseNotes.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(m.releaseNotes))throw Error('Некорректное описание релиза.');
 return m as unknown as PublisherManifest;
}
export function manifestBase64(bytes:ArrayBuffer):string{
 const a=new Uint8Array(bytes);let text='';
 for(let i=0;i<a.length;i+=16384)text+=String.fromCharCode(...a.subarray(i,i+16384));
 return btoa(text);
}
export async function sha256Hex(blob:Blob):Promise<string>{
 const digest=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
 return [...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export function matchesMsiHeader(v:Uint8Array):boolean{
 return v.length>=8&&[0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1].every((x,i)=>v[i]===x);
}
export function releaseMatches(r:RemoteUpdateRelease,m:PublisherManifest,id:string):boolean{
 return r.status==='draft'&&r.id.toLowerCase()===id.toLowerCase()&&r.version===m.version&&r.size===m.size&&r.sha256.toLowerCase()===m.sha256.toLowerCase();
}
const versionParts=(v:string|undefined)=>{
 if(!v||! /^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/.test(v))return null;
 const [a,b,c]=v.split('.').map(Number);
 return a!<=255&&b!<=255&&c!<=65535?[a!,b!,c!]:null;
};
export function compareRemoteVersions(a:string|undefined,b:string|undefined):number|null{
 const x=versionParts(a),y=versionParts(b);if(!x||!y)return null;
 for(let i=0;i<x.length;i++){const d=x[i]!-y[i]!;if(d!==0)return Math.sign(d);}
 return 0;
}
export function bootstrapRequired(agentVersion:string|undefined):boolean{
 const cmp=compareRemoteVersions(agentVersion,MIN_REMOTE_AGENT);
 return cmp===null||cmp<0;
}
export function canStageRemote(agentVersion:string|undefined,shellVersion:string|undefined,targetVersion:string):boolean{
 const a=compareRemoteVersions(agentVersion,targetVersion),s=compareRemoteVersions(shellVersion,targetVersion);
 return !bootstrapRequired(agentVersion)&&!bootstrapRequired(shellVersion)&&a!==null&&a<0&&s!==null&&s<0;
}
export function canApplyRemote(capability:unknown,state:RemoteTargetState,authorized:boolean):boolean {
 return capability===true&&!authorized&&(state==='staged'||state==='waiting');
}
export function canCancelRemote(state:RemoteTargetState):boolean{return ['queued','downloading','staged','waiting'].includes(state);}
export function activeRemoteTarget(state:RemoteTargetState):boolean{return canCancelRemote(state)||state==='applying';}
/** Display a fresh, matching heartbeat independently of the server's deferred target reconciliation. */
export function reportedRemoteInstall(pc: {approved?:boolean;status:string;agentVersion?:string;shellVersion?:string;lastHeartbeatAt?:string}|undefined, target:{state:RemoteTargetState;updatedAt:string}|undefined, version:string|undefined):boolean {
 if(!pc||!target||!version||pc.approved!==true||pc.status==='offline'||!['staged','waiting'].includes(target.state))return false;
 const seen=Date.parse(pc.lastHeartbeatAt??''),changed=Date.parse(target.updatedAt);
 return Number.isFinite(seen)&&Number.isFinite(changed)&&seen>=changed&&compareRemoteVersions(pc.agentVersion,version)===0&&compareRemoteVersions(pc.shellVersion,version)===0;
}
