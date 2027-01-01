import type { Env } from './env';
import { usageEnabled } from './env';
import { requireOperator, type Device } from './auth';
import { HttpError, json } from './http';
import { launcherPresets } from './catalog-policy';
import { isUuid } from './realtime';

const MAX_GAP_MS=15_000; // Local 5s heartbeat gap; production 60s heartbeat is bounded separately.
const day=(ms:number)=>new Date(ms).toISOString().slice(0,10);
type Sample={kind:'app'|'game',id:string,title:string,startedAt:string};
type Row=Record<string,any>;
function label(value:unknown):string|null {
  return typeof value==='string'&&value.trim().length>0&&value.length<=120&&!/[\u0000-\u001f\u007f\\/:]/u.test(value)
    ? value.trim():null;
}
function start(value:unknown,received:number):string|null {
  if(typeof value!=='string'||value.length>40)return null;
  const ms=Date.parse(value);
  return Number.isFinite(ms)&&ms>0&&ms<=received+60_000?new Date(ms).toISOString():null;
}

export async function recordHomeUsage(env:Env,device:Device,session:{id:string;private_admin:number}|null,data:Row,receivedAt:string) {
  if(!usageEnabled(env)||!device.approved)return;
  // Keep only keys needed to deduplicate this device's current player session.
  if(!session||session.private_admin){
    await env.DB.prepare('DELETE FROM home_usage_seen WHERE pc_id=?').bind(device.id).run();
    return;
  }
  if(data.currentSessionId!==session.id)return;
  await env.DB.prepare('DELETE FROM home_usage_seen WHERE pc_id=? AND session_id<>?').bind(device.id,session.id).run();
  const received=Date.parse(receivedAt), today=day(received), midnight=Date.parse(today+'T00:00:00.000Z');
  const samples=new Map<string,Sample>();
  const presetTitles=new Map(launcherPresets.map(p=>[p.id,p.title]));
  const insert=(kind:Sample['kind'],id:unknown,title:unknown,started:unknown)=>{
    if(typeof id!=='string'||!isUuid(id))return;
    const t=label(title),s=start(started,received);
    if(t&&s)samples.set(kind+':'+id,{kind,id,title:t,startedAt:s});
  };
  if(Array.isArray(data.runningApps))for(const a of data.runningApps.slice(0,64))if(a&&typeof a==='object')
    insert('app',a.appId,presetTitles.get(a.appId)??a.title,a.startedAt);
  if(Array.isArray(data.clubRunningGames))for(const g of data.clubRunningGames.slice(0,64))if(g&&typeof g==='object')
    insert('game',g.appId,g.title,g.startedAt);
  if(Array.isArray(data.runningGames)&&data.runningGames.length) {
    const ids=[...new Set(data.runningGames.slice(0,64).map((g:any)=>g?.gameId).filter((id:any)=>typeof id==='string'&&isUuid(id)))];
    if(ids.length){
      const games=(await env.DB.prepare('SELECT id,game_json FROM game_catalog WHERE id IN ('+ids.map(()=>'?').join(',')+')').bind(...ids).all<{id:string;game_json:string}>()).results;
      const titles=new Map(games.map(g=>{try{return [g.id,JSON.parse(g.game_json).title]}catch{return [g.id,null]}}));
      for(const g of data.runningGames.slice(0,64))if(g&&typeof g==='object')insert('game',g.gameId,titles.get(g.gameId),g.startedAt);
    }
  }
  // A missing item immediately breaks interval continuity. Retain its launch key temporarily to deduplicate restarts/retries.
  // A reported process starting before the session is not counted until observed in that session.
  for(const s of samples.values()){
    const key=[device.id,session.id,s.kind,s.id,s.startedAt];
    const elapsed='CASE WHEN last_seen_ms>0 AND ?-last_seen_ms BETWEEN 1 AND '+(env.MODE==='local'?MAX_GAP_MS:90_000)+' THEN ?-last_seen_ms ELSE 0 END';
    // Aggregate in one D1 transaction per item. A day boundary splits the observed interval accurately.
    const prior='SELECT last_seen_ms FROM home_usage_seen WHERE pc_id=? AND session_id=? AND kind=? AND item_id=? AND launched_at=?';
    const common=' ON CONFLICT(day,pc_id,kind,item_id) DO UPDATE SET title=excluded.title,launches=launches+excluded.launches,duration_ms=duration_ms+excluded.duration_ms';
    const stmts=[
      env.DB.prepare('INSERT INTO home_usage_pc_daily(day,pc_id,kind,item_id,title,launches,duration_ms) SELECT ?,?,?,?,?,0,MAX(0,MIN(?-last_seen_ms,('+elapsed+')) ) FROM ('+prior+') WHERE last_seen_ms>0 AND last_seen_ms<?'+common)
        .bind(day(midnight-1),device.id,s.kind,s.id,s.title,midnight,received,received,...key,midnight),
      env.DB.prepare('INSERT INTO home_usage_pc_daily(day,pc_id,kind,item_id,title,launches,duration_ms) SELECT ?,?,?,?,?,CASE WHEN last_seen_ms IS NULL THEN 1 ELSE 0 END,COALESCE(MAX(0,MIN(?-MAX(last_seen_ms,?),('+elapsed+'))),0) FROM (SELECT ('+prior+') AS last_seen_ms) WHERE 1'+common)
        .bind(today,device.id,s.kind,s.id,s.title,received,midnight,received,received,...key),
      env.DB.prepare('INSERT INTO home_usage_seen(pc_id,session_id,kind,item_id,launched_at,last_seen_ms) VALUES(?,?,?,?,?,?) ON CONFLICT(pc_id,session_id,kind,item_id,launched_at) DO UPDATE SET last_seen_ms=MAX(last_seen_ms,excluded.last_seen_ms)')
        .bind(...key,received)
    ];
    await env.DB.batch(stmts);
  }
  const keys=[...samples.values()].map(s=>s.kind+':'+s.id+':'+s.startedAt);
  // Invalid/missing telemetry fields must not accidentally mark old clients as reporting no apps.
  {
    await env.DB.prepare('UPDATE home_usage_seen SET last_seen_ms=0 WHERE pc_id=? AND session_id=? AND last_seen_ms>0 AND (? OR kind=\'game\') AND (kind||\':\'||item_id||\':\'||launched_at) NOT IN (SELECT value FROM json_each(?))')
      .bind(device.id,session.id,Array.isArray(data.runningApps)?1:0,JSON.stringify(keys)).run();
  }
}

export async function handleHomeStats(req:Request,env:Env):Promise<Response|null>{
  const url=new URL(req.url);
  if(url.pathname!=='/api/v1/admin/home-usage'||!usageEnabled(env))return null;
  await requireOperator(req,env);
  if(req.method!=='GET')throw new HttpError(405,'methodNotAllowed','Method not allowed');
  const days=Number(url.searchParams.get('days')??7);
  if(![7,30,90].includes(days))throw new HttpError(400,'validation','Choose 7, 30 or 90 days');
  const cutoff=day(Date.now()-(days-1)*86_400_000);
  const pcId=url.searchParams.get('pcId');
  if(pcId!==null&&!isUuid(pcId))throw new HttpError(400,'validation','Invalid PC');
  const source=pcId===null?'SELECT day,kind,item_id,title,launches,duration_ms FROM home_usage_daily UNION ALL SELECT day,kind,item_id,title,launches,duration_ms FROM home_usage_pc_daily':'SELECT day,kind,item_id,title,launches,duration_ms FROM home_usage_pc_daily WHERE pc_id=?';
  const rows=(await env.DB.prepare('SELECT kind,item_id AS id,MAX(title) AS title,SUM(launches) AS launches,SUM(duration_ms) AS durationMs FROM ('+source+') WHERE day>=? GROUP BY kind,item_id ORDER BY durationMs DESC,launches DESC LIMIT 200').bind(...(pcId===null?[cutoff]:[pcId,cutoff])).all()).results;
  return json({days,items:rows,pcId});
}
