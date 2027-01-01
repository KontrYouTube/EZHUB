import { consoleSessionCutoffs } from './console-session';
import type { Env } from './env';
import { privateFeatures, applicationLogin } from './env';
import { requireOperator, requireDevice, requirePlayer, verifyPrivateAdmin, sha256 } from './auth';
import type { ConsolePrincipal, Device, Player, User } from './auth';
import { HttpError, json, readJson } from './http';

const policySql = `SELECT COALESCE(p.allow_guest_downloads,0) AS allowed,s.version FROM devices d
  CROSS JOIN club_settings s LEFT JOIN home_pc_downloads p ON p.pc_id=d.id
  WHERE d.id=? AND d.approved=1 AND d.deleted_at IS NULL AND s.id=1`;
const current = async (env:Env,pcId:string) => {
  const row=await env.DB.prepare(policySql).bind(pcId).first<{allowed:number;version:number}>();
  if(!row)throw new HttpError(404,'notFound','Approved PC not found');
  return {allowGuestDownloads:row.allowed===1,configVersion:Number(row.version)};
};
export async function handleHomePcDownloads(req:Request,env:Env,path:string):Promise<Response|null> {
  if(!privateFeatures(env))return null;
  const match=/^\/api\/v1\/(admin\/pcs|agents)\/([^/]+)\/download-policy$/.exec(path);
  if(!match)return null;
  const local=match[1]==='agents',pcId=match[2]!;
  let actor:string,device:Device|undefined,player:Player|undefined,verified:User|undefined,operator:ConsolePrincipal|undefined;
  if(local){
    device=await requireDevice(req,env);
    if(device.id!==pcId)throw new HttpError(403,'forbidden','PC does not match agent token');
    player=await requirePlayer(req,env,device);
    actor=player.id;
  }else {operator=await requireOperator(req,env);actor=operator.id;}
  if(req.method==='GET'&&!local)return json(await current(env,pcId));
  if(req.method!=='PATCH')throw new HttpError(405,'methodNotAllowed','Method not allowed');
  const body=await readJson<Record<string,unknown>>(req,1024);
  const keys=body&&typeof body==='object'&&!Array.isArray(body)?Object.keys(body):[];
  const credentials=keys.includes('username')||keys.includes('password');
  if(!body||Array.isArray(body)||typeof body!=='object'||typeof body.allowGuestDownloads!=='boolean'||
      keys.some(k=>!['allowGuestDownloads','username','password'].includes(k))||
      (!credentials&&keys.length!==1)||
      (credentials&&(!local||keys.length!==3||typeof body.username!=='string'||typeof body.password!=='string')))
    throw new HttpError(400,'validation','Invalid download policy or administrator credentials');
  if(local&&player){
    if(credentials){
      // Validate only the supplied administrator credentials, without creating an admin token/session.
      verified=await verifyPrivateAdmin(req,env,body.username,body.password);
      actor=verified.id;
    }else if(player.role!=='admin')throw new HttpError(403,'forbidden','Administrator required');
  }
  const value=body.allowGuestDownloads?1:0;
  const stamp=new Date().toISOString();
  // Keep the same proof bound to the device, player and administrator when committing the policy.
  // The extra predicates prevent a revoked token/session or modified administrator account from winning a race.
  let valid='EXISTS(SELECT 1 FROM devices WHERE id=? AND approved=1 AND deleted_at IS NULL)';
  const guardArgs:(string|number)[]=[pcId];
  if(verified&&device&&player){
    valid+=` AND EXISTS(SELECT 1 FROM devices WHERE id=? AND credentials_version=? AND approved=1 AND deleted_at IS NULL)
      AND EXISTS(SELECT 1 FROM user_tokens t JOIN users u ON u.id=t.user_id JOIN sessions s ON s.id=t.session_id
        WHERE t.token_hash=? AND t.pc_id=? AND t.user_id=? AND t.session_id=? AND t.auth_version=? AND u.auth_version=t.auth_version
          AND u.deleted_at IS NULL AND u.banned=0 AND s.ended_at IS NULL AND s.pc_id=t.pc_id AND s.user_id=u.id)
      AND EXISTS(SELECT 1 FROM users WHERE id=? AND auth_version=? AND role='admin' AND deleted_at IS NULL AND banned=0)`;
    guardArgs.push(device.id,device.credentials_version,player.token_hash,device.id,player.id,player.session_id,player.auth_version,verified.id,verified.auth_version);
  }
  if(operator?.role==='cashier'){
    valid+=" AND EXISTS(SELECT 1 FROM cashiers c JOIN cashier_tokens t ON t.cashier_id=c.id AND t.auth_version=c.auth_version WHERE c.id=? AND c.auth_version=? AND c.banned=0 AND c.deleted_at IS NULL AND t.token_hash=? AND t.created_at>? AND t.last_used_at>?)";
    const token=/^Bearer (\S+)$/i.exec(req.headers.get('Authorization')??'')?.[1]??'';
    guardArgs.push(operator.id,operator.auth_version,await sha256(token),...consoleSessionCutoffs(token,applicationLogin(env),true));
  }
  const result=await env.DB.batch([
    env.DB.prepare(`INSERT INTO home_pc_downloads(pc_id,allow_guest_downloads)
       SELECT ?,? WHERE ${valid}
       ON CONFLICT(pc_id) DO UPDATE SET allow_guest_downloads=excluded.allow_guest_downloads`).bind(pcId,value,...guardArgs),
    env.DB.prepare(`UPDATE club_settings SET version=version+1,updated_at=? WHERE id=1 AND ${valid}`).bind(stamp,...guardArgs),
    env.DB.prepare(`INSERT INTO club_events(id,kind,${operator?.role==='cashier'?'cashier_id':'user_id'},pc_id,at) SELECT ?,?,?,?,? WHERE ${valid}`)
       .bind(crypto.randomUUID(),value?'pcDownloadsAllowed':'pcDownloadsBlocked',actor,pcId,stamp,...guardArgs)
  ]);
  if(!result[0]?.meta.changes)throw verified
    ?new HttpError(409,'conflict','Administrator or player session changed; try again')
    :new HttpError(404,'notFound','Approved PC not found');
  return json(await current(env,pcId));
}
