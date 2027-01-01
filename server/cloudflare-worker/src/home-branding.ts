import { HttpError } from './http';

type Obj=Record<string,any>;
const invalid=(label:string):never=>{throw new HttpError(400,'validation','Invalid or unsupported customization: '+label)};
const obj=(v:unknown,label:string):Obj=>{if(!v||typeof v!=='object'||Array.isArray(v))return invalid(label);return v as Obj;};
function only(v:Obj,keys:string[],label:string){for(const k of Object.keys(v))if(!keys.includes(k))invalid(label+'.'+k);}
const choice=(v:unknown,values:string[],label:string)=>typeof v==='string'&&values.includes(v)?v:invalid(label);
const bool=(v:unknown,label:string)=>typeof v==='boolean'?v:invalid(label);
const color=(v:unknown,label:string)=>typeof v==='string'&&/^#[0-9A-Fa-f]{6}$/.test(v)?v.toUpperCase():invalid(label);
const text=(v:unknown,max:number,label:string)=>typeof v==='string'&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v)?v:invalid(label);
const media=(v:unknown,label:string)=>{
 if(v===null)return null;
 if(typeof v!=='string')return invalid(label);
 if(v.startsWith('data:')){
  const m=/^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$/.exec(v);
  if(!m||m[2]!.length>174764)return invalid(label);
  try{
   const b=atob(m[2]!);
   const marker=m[1]==='png'?b.startsWith('\x89PNG\r\n\x1a\n'):m[1]==='jpeg'?b.startsWith('\xff\xd8\xff'):m[1]==='gif'?/^GIF8[79]a/.test(b):b.startsWith('RIFF')&&b.slice(8,12)==='WEBP';
   if(!marker||b.length>131072)return invalid(label);
  }catch{return invalid(label);}
  return v;
 }
 if(v.length>2048)return invalid(label);
 try{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||u.hostname==='localhost'||u.hostname.endsWith('.local')||/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)||u.hostname.includes(':'))return invalid(label);return u.toString();}catch{return invalid(label);}
};
const logoPositions=['topLeft','topCenter','topRight','center','bottomLeft','bottomRight'];
const screens=['lock','idle','desktop'] as const;
export const homeFeatures={shop:false,chat:false,booking:false,tournaments:false,topup:false,qrLogin:false,apps:true,profile:true,callAdmin:true,lockScreenPower:false};
export function homeBranding(raw:Obj):Obj{
 const theme=raw.theme??'default';
 return {clubName:raw.clubName??'EZHUB',accent:raw.accent??(theme==='light'?'#0369A1':theme==='neon'?'#F0ABFC':'#9ADFFF'),logoUrl:raw.logoUrl??null,wallpaperUrl:raw.wallpaperUrl??null,theme,...raw,idle:{...(raw.idle??{}),prices:false}};
}
export function mergeHomeBranding(old:Obj,value:unknown):Obj{
 const raw=obj(value,'branding'); only(raw,['clubName','accent','logoUrl','wallpaperUrl','theme','pcLabel','lock','idle','desktop','font','tint'],'branding');
 const next=homeBranding(old);
 for(const [key,v] of Object.entries(raw)){
  if(key==='clubName'){const name=text(v,64,key).trim();if(!name)invalid(key);next[key]=name;}
  else if(key==='theme')next[key]=choice(v,['default','light','neon'],key);
  else if(key==='font')next[key]=choice(v,['unbounded','inter','mono'],key);
  else if(key==='accent'||key==='tint')next[key]=v===null&&key==='tint'?null:color(v,key);
  else if(key==='logoUrl'||key==='wallpaperUrl')next[key]=media(v,key);
  else if(key==='pcLabel'){
    const o=obj(v,key);only(o,['format','large','lock','idle','topBar'],key);
    next[key]={...next[key]};
    for(const [k,x] of Object.entries(o))next[key][k]=k==='format'?choice(x,['nameZone','name','number'],k):bool(x,k);
  }else{
    const o=obj(v,key);only(o,['logo','wallpaperUrl','dim','blur','clock','language','prices','freeBadge','title','subtitle','cta'],key);
    const out:Obj={};
    for(const [k,x] of Object.entries(o)){
      if(k==='logo'){
        const l=obj(x,'logo');only(l,['show','position','size','name'],'logo');
        out.logo={};for(const [field,val] of Object.entries(l))out.logo[field]=field==='position'?choice(val,key==='desktop'?['topLeft']:key==='lock'?logoPositions.slice(0,4):logoPositions,field):field==='size'?choice(val,key==='desktop'?['s','m','l']:['s','m','l','xl'],field):bool(val,field);
      }else if(k==='wallpaperUrl')out[k]=media(x,k);
      else if(k==='dim'){if(x!==null&&(typeof x!=='number'||!Number.isFinite(x)||x<0||x>80))invalid(k);out[k]=x;}
      else if(k==='blur')out[k]=x===null?null:bool(x,k);
      else if(k==='title'||k==='subtitle'||k==='cta'){const words=obj(x,k);only(words,['ru','uz','en'],k);out[k]=Object.fromEntries(Object.entries(words).map(([lang,y])=>[lang,text(y,k==='subtitle'?120:60,k)]));}
      else if(k==='prices'){if(x!==false)invalid('prices');out[k]=false;}
      else out[k]=bool(x,k);
    }
    next[key]=out;
  }
 }
 next.idle={...next.idle,prices:false};
 if(JSON.stringify(next).length>900000)invalid('images too large');
 return next;
}
export function homeShellClub(branding:Obj){
 const b=homeBranding(branding),look:Obj={font:b.font??'unbounded',tint:b.tint??null};
 for(const screen of screens){
  const s=b[screen]??{},l=s.logo??{};
  look[screen]={logo:{show:l.show!==false,position:l.position??'topLeft',size:l.size??'m',name:l.name!==false},wallpaperUrl:s.wallpaperUrl??(screen==='idle'?null:b.wallpaperUrl),dim:s.dim??null,blur:s.blur??null,clock:s.clock!==false,language:s.language!==false,prices:false,freeBadge:s.freeBadge!==false,title:s.title??null,subtitle:s.subtitle??null,cta:s.cta??null};
 }
 return {name:b.clubName,accent:b.accent,logoUrl:b.logoUrl,wallpaperUrl:b.wallpaperUrl,pcLabel:b.pcLabel??{format:'nameZone',large:false,lock:true,idle:true,topBar:true},look,selfSignup:false};
}

