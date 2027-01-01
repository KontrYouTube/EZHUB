import type { Env } from './env';
import { applicationLogin } from './env';
import { requireOperator, sha256 } from './auth';
import { consoleSessionCutoffs } from './console-session';
import { HttpError, json, readJson } from './http';
import { isUuid } from './realtime';

const path='/api/v1/admin/update-plans';
const statuses=['planned','inProgress','completed','rejected','postponed'] as const;
type Status=typeof statuses[number];
const assignees=['anton','alfred'] as const;
type Assignee=typeof assignees[number];
// Calculate the owner inside the write to avoid races with simultaneous new tasks.
const balancedAssignee="(SELECT CASE WHEN COUNT(CASE WHEN assignee='anton' THEN 1 END)<=COUNT(CASE WHEN assignee='alfred' THEN 1 END) THEN 'anton' ELSE 'alfred' END FROM update_plans WHERE status IN ('planned','inProgress'))";
type PlanRow={id:string;title:string;description:string;status:Status;assignee:Assignee|null;revision:number;created_at:string;updated_at:string};
const columns='id,title,description,status,assignee,revision,created_at,updated_at';
const limit=1000;
const item=(r:PlanRow)=>({id:r.id,title:r.title,description:r.description,status:r.status,assignee:r.assignee,revision:r.revision,createdAt:r.created_at,updatedAt:r.updated_at});
const invalid=()=>{throw new HttpError(400,'validation','Invalid update plan');};

function input(body:unknown,editing:boolean):{title:string;description:string;status:Status;assignee:Assignee|null;revision:number}{
 if(!body||typeof body!=='object'||Array.isArray(body))return invalid();
 const b=body as Record<string,unknown>;
 const keys=editing?['title','description','status','assignee','revision']:['title','description','status','assignee'];
 if(Object.keys(b).some(key=>!keys.includes(key)))return invalid();
 const {title,description,status,assignee,revision}=b;
 if(assignee!==undefined&&assignee!==null&&!assignees.includes(assignee as Assignee))return invalid();
 if(typeof title!=='string'||!title.trim()||title.length>160||/[\u0000-\u001f\u007f]/u.test(title)||
    typeof description!=='string'||description.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(description)||
    typeof status!=='string'||!statuses.includes(status as Status))return invalid();
 if(editing&&(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<1))return invalid();
 return {title:title.trim(),description:description.trim(),status:status as Status,assignee:(assignee??null) as Assignee|null,revision:editing?revision as number:1};
}

export async function handleUpdatePlans(req:Request,env:Env):Promise<Response|null>{
 const url=new URL(req.url);
 if(url.pathname!==path&&!url.pathname.startsWith(path+'/'))return null;
 // The device router already rejects admin paths; retain a handler-side boundary too.
 if(env.SURFACE!=='admin')return null;
 const admin=await requireOperator(req,env);
 if(admin.role!=='admin')throw new HttpError(403,'forbidden','Administrator required');
 if(url.pathname===path&&req.method==='GET'){
  const rows=(await env.DB.prepare('SELECT '+columns+' FROM update_plans ORDER BY updated_at DESC,id DESC LIMIT ?').bind(limit).all<PlanRow>()).results;
  return json({items:rows.map(item),limit});
 }
 const creating=url.pathname===path&&req.method==='POST';
 const id=url.pathname===path?'':url.pathname.slice(path.length+1);
 const editing=isUuid(id)&&req.method==='PUT';
 if(!creating&&!editing){
  if(url.pathname!==path&&!isUuid(id))throw new HttpError(404,'notFound','Plan not found');
  throw new HttpError(405,'methodNotAllowed','Method not allowed');
 }
 const data=input(await readJson<unknown>(req,32*1024),editing);
 const token=/^Bearer (\S+)$/i.exec(req.headers.get('Authorization')??'')?.[1]??'';
 const tokenHash=await sha256(token),now=new Date().toISOString();
 // Require the exact current administrator token/credential version again inside the write,
 // so concurrent logout, revocation or a role change cannot authorize a stale edit.
 const guard="EXISTS(SELECT 1 FROM users u JOIN admin_tokens a ON a.user_id=u.id AND a.auth_version=u.auth_version WHERE u.id=? AND u.auth_version=? AND u.role='admin' AND u.banned=0 AND u.deleted_at IS NULL AND a.token_hash=? AND a.created_at>? AND a.last_used_at>?)";
 const auth=[admin.id,admin.auth_version,tokenHash,...consoleSessionCutoffs(token,applicationLogin(env),false)];
 if(creating){
  const row=await env.DB.prepare('INSERT INTO update_plans(id,title,description,status,assignee,revision,created_at,updated_at,created_by,updated_by) SELECT ?,?,?,?,COALESCE(?,CASE WHEN ? IN (\'planned\',\'inProgress\') THEN '+balancedAssignee+' END),1,?,?,?,? WHERE '+guard+' AND (SELECT COUNT(*) FROM update_plans) < ? RETURNING '+columns)
    .bind(crypto.randomUUID(),data.title,data.description,data.status,data.assignee,data.status,now,now,admin.id,admin.id,...auth,limit).first<PlanRow>();
  if(row)return json({item:item(row)},201);
  await requireOperator(req,env);
  throw new HttpError(409,'conflict','Update plan limit reached');
 }
 const row=await env.DB.prepare('UPDATE update_plans SET title=?,description=?,status=?,assignee=COALESCE(?,assignee,CASE WHEN ? IN (\'planned\',\'inProgress\') THEN '+balancedAssignee+' END),revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=? AND '+guard+' RETURNING '+columns)
  .bind(data.title,data.description,data.status,data.assignee,data.status,now,admin.id,id,data.revision,...auth).first<PlanRow>();
 if(row)return json({item:item(row)});
 await requireOperator(req,env);
 const exists=await env.DB.prepare('SELECT id FROM update_plans WHERE id=?').bind(id).first();
 throw exists?new HttpError(409,'conflict','Plan was changed; reload before editing'):new HttpError(404,'notFound','Plan not found');
}
