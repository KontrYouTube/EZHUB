/** D1 state machine; the authorization condition and single-use mutation occur in the same SQLite update.
 * Each authorized mutation and event are in one D1 atomic batch. No external URL or bytes traverse the worker. */
export type Status = 'pending' | 'approved' | 'denied' | 'consumed' | 'cancelled' | 'expired';
export type ResultStatus = 'completed' | 'failed' | 'cancelled';
export interface DownloadInput {
  id:string; pc_id:string; pc_name:string; pc_number:number; user_id:string; username:string; session_id:string;
  login_token_hash:string; connection_epoch:string; credential_version:number; auth_version:number;
  fingerprint:string; file_name:string; extension:string; size_bytes:number|null; domain:string;
  lan_ipv4:string|null; tailscale_ipv4:string|null;
}
export interface DownloadRow extends DownloadInput {
  status:Status; created_at:string; expires_at:string; decided_at:string|null; consumed_at:string|null;
  decision_by:string|null; result_status:ResultStatus|null; result_at:string|null; result_bytes:number|null;
  transition_id:string|null;
}
export interface PlayerBinding {
  pcId:string; userId:string; sessionId:string; token:string; version:number; authVersion:number;
}
export interface AdminBinding { id:string; authVersion:number; token?:string; cashier?:boolean; strict?:boolean; cutoffs?:[string,string] }

export const isPending = (row:DownloadRow) => row.status === 'pending' || row.status === 'approved';

export function publicRow(r:DownloadRow) {
  return {
    id:r.id,pcId:r.pc_id,pcName:r.pc_name,pcNumber:r.pc_number,userId:r.user_id,username:r.username,sessionId:r.session_id,
    fileName:r.file_name,extension:r.extension,sizeBytes:r.size_bytes,domain:r.domain,lanIpv4:r.lan_ipv4,
    tailscaleIpv4:r.tailscale_ipv4,status:r.status,createdAt:r.created_at,expiresAt:r.expires_at,
    decidedAt:r.decided_at,consumedAt:r.consumed_at,decisionBy:r.decision_by,
    resultStatus:r.result_status,resultAt:r.result_at,resultBytes:r.result_bytes,
  };
}

// The row alias is always r. The live check is correlated to its original credentials, player token,
// device, session and connection generation rather than relying on a separate preflight SELECT.
const LIVE = [
  "EXISTS (SELECT 1 FROM sessions s",
  "JOIN user_tokens t ON t.session_id=s.id AND t.pc_id=s.pc_id AND t.user_id=s.user_id",
  "JOIN users u ON u.id=s.user_id",
  "JOIN devices d ON d.id=s.pc_id",
  "JOIN device_state ds ON ds.pc_id=d.id",
  "WHERE s.id=r.session_id AND s.pc_id=r.pc_id AND s.user_id=r.user_id AND s.ended_at IS NULL",
  "AND t.token_hash=r.login_token_hash AND t.auth_version=r.auth_version AND t.expires_at>?",
  "AND u.auth_version=r.auth_version AND u.username=r.username AND u.banned=0 AND u.deleted_at IS NULL",
  "AND ((u.role='member' AND s.private_admin=0 AND lower(u.username) IN ('ez1','ez2','ez3','ez4','ez5')) OR",
  "(u.role='admin' AND lower(u.username)='admin' AND s.private_admin=1))",
  "AND d.credentials_version=r.credential_version AND d.approved=1 AND d.number BETWEEN 1 AND 5 AND d.number=r.pc_number AND d.maintenance=0 AND d.deleted_at IS NULL",
  "AND ds.connection_epoch=r.connection_epoch AND ds.connection_credentials_version=r.credential_version AND ds.connection_expires_at>? AND ds.last_heartbeat_at>?",
  "AND ds.status NOT IN ('offline','maintenance','locked'))",
].join(' ');
const PLAYER = 'r.pc_id=? AND r.user_id=? AND r.session_id=? AND r.login_token_hash=? AND r.credential_version=? AND r.auth_version=?';
const ADMIN = "EXISTS(SELECT 1 FROM users a WHERE a.id=? AND a.auth_version=? AND lower(a.username)='admin' AND a.role='admin' AND a.banned=0 AND a.deleted_at IS NULL";
const CASHIER = "EXISTS(SELECT 1 FROM cashiers a JOIN cashier_tokens t ON t.cashier_id=a.id AND t.auth_version=a.auth_version WHERE a.id=? AND a.auth_version=? AND a.banned=0 AND a.deleted_at IS NULL AND t.token_hash=? AND t.created_at>? AND t.last_used_at>?";
const ADMIN_TOKEN = ' AND EXISTS(SELECT 1 FROM admin_tokens at WHERE at.token_hash=? AND at.user_id=a.id AND at.auth_version=a.auth_version AND at.created_at>? AND at.last_used_at>?)';
const lists = (p:PlayerBinding) => [p.pcId,p.userId,p.sessionId,p.token,p.version,p.authVersion];
const shift = (now:string, ms:number) => new Date(Date.parse(now)+ms).toISOString();
const liveParams = (now:string) => [now,now,shift(now,-120_000)];
const fields = ['id','pc_id','pc_name','pc_number','user_id','username','session_id','login_token_hash','connection_epoch','credential_version','auth_version','fingerprint','file_name','extension','size_bytes','domain','lan_ipv4','tailscale_ipv4'] as const;

export class DownloadStore {
  private readonly db:D1Database;
  private readonly live:string;private readonly admin:string;
  constructor(db:D1Database,flexible=false) { this.db=db;
    this.live=flexible?LIVE.replace(" AND lower(u.username) IN ('ez1','ez2','ez3','ez4','ez5')","").replace(" AND lower(u.username)='admin'",""):LIVE;
    this.admin=flexible?ADMIN.replace(" AND lower(a.username)='admin'",""):ADMIN;
  }

  get(id:string):Promise<DownloadRow|null> {
    return this.db.prepare('SELECT * FROM download_requests WHERE id=?').bind(id).first<DownloadRow>();
  }
  async list():Promise<DownloadRow[]> {
    return (await this.db.prepare('SELECT * FROM download_requests ORDER BY julianday(created_at) DESC,id DESC LIMIT 200').all<DownloadRow>()).results;
  }

  private async mutate(
    statement:D1PreparedStatement,id:string,transition:string,at:string,action:Status|string|null,kind:'player'|'admin'|'system',actor:string|null,
  ):Promise<DownloadRow|null> {
    const event = this.db.prepare(
      "INSERT INTO download_request_events(id,request_id,at,action,actor_kind,actor_id) SELECT ?,r.id,?,coalesce(?,r.status),?,? FROM download_requests r WHERE r.id=? AND r.transition_id=?"
    ).bind(transition,at,action,kind,actor,id,transition);
    const results = await this.db.batch<DownloadRow>([statement,event]);
    return results[0]?.results[0] ?? null;
  }

  /** Guard live login, connection and rate limits on the INSERT itself, including concurrent creates. */
  create(input:DownloadInput,now:string):Promise<DownloadRow|null> {
    const transition=crypto.randomUUID(), expires=shift(now,120_000);
    const source=fields.map(f=>'? AS '+f).join(',');
    const statement = this.db.prepare(
      'INSERT INTO download_requests ('+fields.join(',')+',status,created_at,expires_at,transition_id) '+
      "SELECT r.*,'pending',?,?,? FROM (SELECT "+source+") AS r WHERE "+this.live+
      ' AND (SELECT count(*) FROM download_requests prev WHERE prev.pc_id=r.pc_id AND prev.created_at>?)<15'+
      " AND (SELECT count(*) FROM download_requests prev WHERE prev.pc_id=r.pc_id AND prev.login_token_hash=r.login_token_hash"+
      " AND prev.connection_epoch=r.connection_epoch AND prev.expires_at>? AND prev.status IN ('pending','approved'))<5"+
      ' ON CONFLICT(id) DO NOTHING RETURNING *'
    ).bind(now,expires,transition,...fields.map(f=>input[f]),...liveParams(now),shift(now,-60_000),now);
    return this.mutate(statement,input.id,transition,now,'pending','player',input.user_id);
  }

  async rateLimited(input:DownloadInput,now:string):Promise<boolean> {
    const row = await this.db.prepare(
      "SELECT (SELECT count(*) FROM download_requests WHERE pc_id=? AND created_at>?) AS recent,"+
      "(SELECT count(*) FROM download_requests WHERE pc_id=? AND login_token_hash=? AND connection_epoch=? AND expires_at>? AND status IN ('pending','approved')) AS active"
    ).bind(input.pc_id,shift(now,-60_000),input.pc_id,input.login_token_hash,input.connection_epoch,now).first<{recent:number;active:number}>();
    return !!row && (row.recent>=15 || row.active>=5);
  }

  async reconcile(row:DownloadRow,epoch:string|null,now:string):Promise<DownloadRow> {
    if(!isPending(row))return row;
    const transition=crypto.randomUUID();
    const statement=this.db.prepare(
      "UPDATE download_requests AS r SET status=CASE WHEN expires_at<=? THEN 'expired' ELSE 'cancelled' END,"+
      "decided_at=coalesce(decided_at,?),transition_id=? WHERE id=? AND status IN ('pending','approved') AND "+
      "(expires_at<=? OR connection_epoch<>? OR NOT "+this.live+") RETURNING *"
    ).bind(now,now,transition,row.id,now,epoch??'',...liveParams(now));
    return await this.mutate(statement,row.id,transition,now,null,'system',null) ?? await this.get(row.id) ?? row;
  }

  decide(row:DownloadRow,target:'approved'|'denied',admin:AdminBinding,epoch:string|null,now:string,player?:PlayerBinding):Promise<DownloadRow|null> {
    // Local administrator authentication has no web token; the already verified auth_version is checked again.
    const transition=crypto.randomUUID();
    if(admin.cashier&&!admin.token)return Promise.resolve(null);
    const statement=this.db.prepare(
      "UPDATE download_requests AS r SET status=?,decided_at=?,decision_by=?,transition_id=?"+
      " WHERE id=? AND status='pending' AND expires_at>? AND connection_epoch=? AND "+this.live+
      " AND "+(admin.cashier?CASHIER:this.admin+(admin.token!==undefined?ADMIN_TOKEN:''))+")"+
      (player?' AND '+PLAYER:'')+' RETURNING *'
    ).bind(target,now,admin.cashier?'cashier':'admin',transition,row.id,now,epoch??'',...liveParams(now),admin.id,admin.authVersion,
      ...(admin.token!==undefined?[admin.token,...(admin.cutoffs??[shift(now,(admin.cashier||admin.strict)?-24*60*60_000:-7*24*60*60_000),shift(now,(admin.cashier||admin.strict)?-60*60_000:-12*60*60_000)])]:[]),...(player?lists(player):[]));
    return this.mutate(statement,row.id,transition,now,target,'admin',admin.id);
  }

  consume(row:DownloadRow,fingerprint:string,player:PlayerBinding,epoch:string|null,now:string):Promise<DownloadRow|null> {
    const transition=crypto.randomUUID();
    const statement=this.db.prepare(
      "UPDATE download_requests AS r SET status='consumed',consumed_at=?,transition_id=?"+
      " WHERE id=? AND status='approved' AND expires_at>? AND fingerprint=? AND connection_epoch=? AND "+PLAYER+
      " AND "+this.live+" RETURNING *"
    ).bind(now,transition,row.id,now,fingerprint,epoch??'',...lists(player),...liveParams(now));
    return this.mutate(statement,row.id,transition,now,'consumed','player',player.userId);
  }

  cancel(row:DownloadRow,player:PlayerBinding,epoch:string|null,now:string):Promise<DownloadRow|null> {
    const transition=crypto.randomUUID();
    const statement=this.db.prepare(
      "UPDATE download_requests AS r SET status='cancelled',decided_at=coalesce(decided_at,?),transition_id=?"+
      " WHERE id=? AND status IN ('pending','approved') AND expires_at>? AND connection_epoch=? AND "+PLAYER+
      " AND "+this.live+" RETURNING *"
    ).bind(now,transition,row.id,now,epoch??'',...lists(player),...liveParams(now));
    return this.mutate(statement,row.id,transition,now,'cancelled','player',player.userId);
  }

  result(row:DownloadRow,result:ResultStatus,bytes:number|null,player:PlayerBinding,epoch:string|null,now:string):Promise<DownloadRow|null> {
    const transition=crypto.randomUUID();
    // Deadline limits claiming only; result is independent, write-once after a consumed transfer.
    const statement=this.db.prepare(
      "UPDATE download_requests AS r SET result_status=?,result_at=max(consumed_at,?),result_bytes=?,transition_id=?"+
      " WHERE id=? AND status='consumed' AND result_status IS NULL AND connection_epoch=? AND "+PLAYER+
      " AND "+this.live+" RETURNING *"
    ).bind(result,now,bytes,transition,row.id,epoch??'',...lists(player),...liveParams(now));
    const event=result==='completed'?'downloadCompleted':result==='failed'?'downloadFailed':'downloadCancelled';
    return this.mutate(statement,row.id,transition,row.consumed_at && now<row.consumed_at?row.consumed_at:now,event,'player',player.userId);
  }
}
