import type { Env } from './env';
import type { ConsolePrincipal } from './auth';
import { HttpError, json, readJson } from './http';

const prefix='f5110100-7e6f-4b69-9010-';
export const launcherPresets=[
 ['000000000001','Steam','steam.exe','tool'],
 ['000000000002','Riot Client','RiotClientServices.exe','tool'],
 ['000000000003','Roblox','RobloxPlayerBeta.exe','tool'],
 ['000000000004','Google Chrome','chrome.exe','browser'],
 ['000000000005','Epic Games Launcher','EpicGamesLauncher.exe','tool'],
 ['000000000006','Battle.net','Battle.net.exe','tool'],
 ['000000000007','EA app','EADesktop.exe','tool'],
 ['000000000008','Ubisoft Connect','UbisoftConnect.exe','tool'],
 ['000000000009','Discord','Discord.exe','voice'],
 ['000000000010','FACEIT','FACEIT.exe','tool'],
 ['000000000011','FACEIT Anti-Cheat','FACEITClient.exe','tool'],
 ['000000000012','TLauncher','TLauncher.exe','tool'],
 ['000000000013','CS 1.6 GoldClient','hl.exe','tool'],
].map(([suffix,title,exe,category])=>({id:prefix+suffix,title:title!,exe:exe!,category:category!}));
const baseIds=new Set(launcherPresets.slice(0,4).map(p=>p.id));
const fail=(status:number,code:string,message:string):never=>{throw new HttpError(status,code,message)};
const now=()=>new Date().toISOString();
type Row=Record<string,any>;
const canonical=(o:any):string=>JSON.stringify(o&&typeof o==='object'&&!Array.isArray(o)?Object.fromEntries(Object.keys(o).filter(k=>o[k]!==undefined).sort().map(k=>[k,JSON.parse(canonical(o[k]))])):Array.isArray(o)?o.map(x=>JSON.parse(canonical(x))):o);
export const explorerFlags=['disableTaskManager','disableRun','disableSettings','hideTaskbar','disableAltTab','disableWinKey'] as const;
export const allowedCombos=['Ctrl+Shift+Esc','Ctrl+Esc','Win+R','Win+E','Win+I','Win+D','Win+L','Win+Tab','Alt+F4','Alt+Esc'] as const;

/** Home lab only: explicit guest UI restrictions, never arbitrary executable rules, privilege/security or system timers. */
export function mergeHomePolicy(old:Row,requested:Row){
 if(!requested||requested.version!==old.version||!Array.isArray(old.processAllowlist?.patterns)) fail(409,'conflict','Policy version changed');
 const next=structuredClone(old),raw=structuredClone(requested);
 if(!raw.explorer||!raw.kiosk||!raw.usb||!raw.processAllowlist)fail(400,'validation','Missing policy fields');
 for(const key of explorerFlags){if(typeof raw.explorer[key]!=='boolean')fail(400,'validation','Invalid Windows policy');next.explorer[key]=raw.explorer[key];}
 if(!Array.isArray(raw.explorer.blockedKeyCombos)||raw.explorer.blockedKeyCombos.some((k:any)=>!allowedCombos.includes(k))||new Set(raw.explorer.blockedKeyCombos).size!==raw.explorer.blockedKeyCombos.length)fail(400,'validation','Unsupported keyboard shortcut');
 next.explorer.blockedKeyCombos=raw.explorer.blockedKeyCombos;
 if(typeof raw.usb.allowStorage!=='boolean'||typeof raw.kiosk.allowVirtualKeyboard!=='boolean')fail(400,'validation','Invalid guest control');
 next.usb.allowStorage=raw.usb.allowStorage;next.kiosk.allowVirtualKeyboard=raw.kiosk.allowVirtualKeyboard;
 // Task Manager and Settings toggles control both registry and exact matching process rule.
 const derived=[['taskmgr.exe','disableTaskManager'],['control.exe','disableSettings']] as const;
 for(const [exe,key] of derived){
   if(next.explorer[key]===old.explorer[key])continue;
   next.processAllowlist.patterns=next.processAllowlist.patterns.filter((p:string)=>p.toLowerCase()!==exe);
   if(next.explorer[key])next.processAllowlist.patterns.push(exe);
 }
 if(canonical({...raw,updatedAt:old.updatedAt})!==canonical({...next,processAllowlist:old.processAllowlist}))fail(400,'validation','Only approved guest UI restrictions can change');
 return next;
}

async function snapshot(env:Env){
 const version=await env.DB.prepare('SELECT catalog_version,policy_version,policy_json FROM club_settings WHERE id=1').first<Row>();
 if(!version)throw Error('Club settings missing');
 const rows=await env.DB.prepare('SELECT id,enabled FROM private_app_catalog').all<{id:string;enabled:number}>();
 const selection=new Map(rows.results.map(r=>[r.id,!!r.enabled]));
 return {version,items:launcherPresets.map(p=>({...p,enabled:selection.get(p.id)??baseIds.has(p.id)}))};
}
/** Server never publishes executable paths, arguments or an arbitrary remote command. */
export async function homeDeviceApps(req:Request,env:Env){
 const s=await snapshot(env),etag='"'+s.version.catalog_version+'"';
 const headers={ETag:etag};
 if(req.headers.get('If-None-Match')===etag)return new Response(null,{status:304,headers});
 return json({items:s.items.map(p=>({id:p.id,title:p.title,exePath:'',iconUrl:'',category:p.category,allowed:p.enabled}))},200,headers);
}
export async function homeAdminApps(req:Request,env:Env,operator:ConsolePrincipal){
 const current=await snapshot(env);
 if(req.method==='GET')return json({version:String(current.version.catalog_version),items:current.items});
 if(req.method!=='PUT')return fail(405,'methodNotAllowed','Method not allowed');
 const input=await readJson<unknown>(req,4096);
 if(!input||typeof input!=='object'||Array.isArray(input))return fail(400,'validation','Object required');
 const b=input as Row;
 if(Object.keys(b).some(k=>!['id','enabled','version'].includes(k))||typeof b.enabled!=='boolean')fail(400,'validation','Only a preset application and its enabled flag are supported');
 const preset=launcherPresets.find(p=>p.id===b.id);
 if(!preset) return fail(400,'validation','Unknown launcher preset');
 if(b.version!==current.version.catalog_version)return fail(409,'conflict','Catalog changed');
 const policy=JSON.parse(current.version.policy_json),version=crypto.randomUUID(),oldVersion=current.version.policy_version;
 const exe=preset.exe.toLowerCase(),existing=policy.processAllowlist.patterns as string[];
 const executables=new Set([exe,...(preset.id===prefix+'000000000010'?['faceit-launcher.exe']:[])]);
 policy.processAllowlist.patterns=existing.filter(p=>!executables.has(p.toLowerCase()));if(!b.enabled)policy.processAllowlist.patterns.push(...executables);
 policy.version=Number(oldVersion)+1;policy.updatedAt=now();
 const result=await env.DB.batch([
  env.DB.prepare("INSERT INTO private_app_catalog(id,enabled) SELECT ?,? WHERE EXISTS(SELECT 1 FROM club_settings WHERE id=1 AND catalog_version=? AND policy_version=?) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled").bind(preset.id,b.enabled?1:0,current.version.catalog_version,oldVersion),
  env.DB.prepare('UPDATE club_settings SET catalog_version=?,policy_json=?,policy_version=?,policy_custom=1,updated_at=? WHERE id=1 AND catalog_version=? AND policy_version=?').bind(version,JSON.stringify(policy),policy.version,policy.updatedAt,current.version.catalog_version,oldVersion),
 ]);
 if(!result[0]?.meta.changes||!result[1]?.meta.changes)fail(409,'conflict','Catalog or policy changed');
 await env.DB.prepare(operator.role==='cashier'?'INSERT INTO club_events(id,kind,cashier_id,at,detail) VALUES(?,?,?,?,?)':'INSERT INTO club_events(id,kind,user_id,at,detail) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),'policySave',operator.id,now(),preset.title).run();
 const next=await snapshot(env);return json({version:String(next.version.catalog_version),items:next.items});
}
