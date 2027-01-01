export type NetAdapter = { name:string; type:'ethernet'|'wifi'|'tailscale'|'other'; status:'up'|'down'|'other'; ipv4Addresses:string[] };
export type NetSnapshot = {lanIpv4:string|null;tailscaleIpv4:string|null;adapters:NetAdapter[]};
export function asObject(value:unknown):Record<string,unknown> {
  return typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
export function ipv4(value:unknown):string|null {
  if(typeof value!=='string'||value.length>15)return null;
  const parts=value.split('.');
  if(parts.length!==4||parts.some(p=>!/^\d{1,3}$/.test(p)||Number(p)>255||String(Number(p))!==p))return null;
  return value;
}
function usable(value:string|null):value is string {
  if(!value)return false;
  const parts=value.split('.').map(Number);
  return parts[0]!>0&&parts[0]!<224&&parts[0]!==127&&!(parts[0]===169&&parts[1]===254);
}
function tail(value:string|null):value is string {
  if(!value)return false;
  const parts=value.split('.').map(Number);
  return parts[0]===100&&parts[1]!>=64&&parts[1]!<=127;
}
const kinds=new Set(['ethernet','wifi','tailscale','other']);
const statuses=new Set(['up','down','other']);
export function sanitizeNetwork(value:unknown):NetSnapshot|null {
  if(!value||typeof value!=='object')return null;
  const data=asObject(value);
  const source=Array.isArray(data.adapters)?data.adapters.slice(0,64):[];
  const adapters:NetAdapter[]=[];
  for(const item of source) {
    const a=asObject(item);
    if(typeof a.name!=='string'||!a.name.trim())continue;
    const addresses=Array.isArray(a.ipv4Addresses)?a.ipv4Addresses.slice(0,16).map(ipv4).filter((v):v is string=>v!==null):[];
    const kind=typeof a.type==='string'&&kinds.has(a.type)?a.type as NetAdapter['type']:'other';
    const status=typeof a.status==='string'&&statuses.has(a.status)?a.status as NetAdapter['status']:'other';
    adapters.push({name:a.name.slice(0,256),type:kind,status,ipv4Addresses:[...new Set(addresses)]});
  }
  const lan=ipv4(data.lanIpv4), tailscale=ipv4(data.tailscaleIpv4);
  return {
    lanIpv4:usable(lan)&&adapters.some(a=>a.status==='up'&&(a.type==='ethernet'||a.type==='wifi')&&a.ipv4Addresses.includes(lan))?lan:null,
    tailscaleIpv4:tail(tailscale)&&adapters.some(a=>a.status==='up'&&a.type==='tailscale'&&a.ipv4Addresses.includes(tailscale))?tailscale:null,
    adapters,
  };
}
export function statusOf(reported:unknown,hasSession:boolean,approved:boolean,maintenance:boolean):string {
  if(!approved||maintenance||reported==='maintenance')return 'maintenance';
  if(reported==='locked')return 'locked';
  return hasSession?'busy':'free';
}
export function etagMatches(ifNoneMatch:string|null,tag:string):boolean {
  return (ifNoneMatch??'').split(',').some(value=>{
    const part=value.trim();
    return part==='*'||part.replace(/^W\//,'')===tag;
  });
}
export function commandPayload(kind:string,text?:string,level?:string,messageId?:string):unknown {
  const note=typeof text==='string'?text.trim():undefined;
  if(note&&note.length>500)throw new Error('Message too long');
  if(kind==='message'){
    if(!note||!messageId)throw new Error('Message required');
    return {id:messageId,from:'Администратор',text:note,level:['info','warning','error'].includes(level??'')?level:'info',requiresAck:true};
  }
  if(kind==='lock')return {reason:'staff',message:note||null};
  if(kind==='unlock')return null;
  if(kind==='reboot'||kind==='shutdown')return {delaySec:5,force:false,message:note||null};
  throw new Error('Unsupported command');
}

export type ClubInventoryItem={id:string;title:string;kind:'app'|'game';installed:boolean|null};
export function sanitizeClubInventory(value:unknown):ClubInventoryItem[]|null {
  if(!Array.isArray(value))return null;
  const items=new Map<string,ClubInventoryItem>();
  for(const raw of value.slice(0,96)){
    const x=asObject(raw);
    if(typeof x.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x.id)||
      typeof x.title!=='string'||!x.title.trim()||x.title.length>120||/[\u0000-\u001f\u007f\\/:]/u.test(x.title)||
      (x.kind!=='app'&&x.kind!=='game')||(x.installed!==null&&typeof x.installed!=='boolean'))continue;
    items.set(x.kind+':'+x.id,{id:x.id,title:x.title.trim(),kind:x.kind,installed:x.installed});
  }
  return [...items.values()];
}
export function sanitizeAcSleepPolicy(value:unknown):'applied'|'failed'|null {
  return value==='applied'||value==='failed'?value:null;
}
