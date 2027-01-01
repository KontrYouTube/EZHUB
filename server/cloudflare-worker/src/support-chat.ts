import { requireDevice, requireOperator, requirePlayer, requestBearerHash } from './auth';
import { consoleSessionCutoffs } from './console-session';
import { applicationLogin, privateFeatures, type Env } from './env';
import { HttpError, json, readJson, readSignedBody } from './http';
import { isUuid, liveSupportSocket } from './realtime';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const guestPath = new RegExp(`^/api/v1/agents/(${uuid})/support-chat/(${uuid})$`);
const threadPath = new RegExp(`^/api/v1/admin/support-chat/(${uuid})(/seen)?$`);
const inboxPath = '/api/v1/admin/support-chat';
const noStore = { 'Cache-Control': 'no-store' };
const clockSql = `clock(now, cutoff, burst_window) AS (
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours'),
    strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 seconds')
)`;
const historyLimit = 50;

type Direction = 'guest' | 'staff';
type Message = { id: string; direction: Direction; text: string; at: string };
type Transcript = { id: string; pcId: string; number: number; messages: Message[] };
type InboxRow = { id: string; pcId: string; number: number; latestAt: string; unreadCount: number };
type TranscriptRow = { id: string; pcId: string; number: number; messageId: string | null;
  direction: Direction; text: string; at: string };
type Gate = { sql: string; args: (number|string)[] };
const bad = () => new HttpError(400, 'validation', 'Invalid chat request');
const unavailable = () => new HttpError(409, 'conflict', 'Current game session or connection changed');
const gone = () => new HttpError(404, 'notFound', 'Support conversation is not available');
const sessionBase = `FROM sessions s JOIN devices d ON d.id=s.pc_id JOIN users guest ON guest.id=s.user_id`;
const sessionValid = `s.ended_at IS NULL AND s.private_admin=0 AND guest.role='member'
  AND guest.banned=0 AND guest.deleted_at IS NULL AND d.approved=1 AND d.deleted_at IS NULL
  AND typeof(d.number)='integer' AND d.number BETWEEN 1 AND 5`;
const threadProjection = 's.id, s.pc_id AS pcId, d.number';

function decodeMessage(value: unknown): {id:string;text:string} {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) throw bad();
  const {id,text} = value as Record<string, unknown>;
  if (!isUuid(id) || id === '00000000-0000-0000-0000-000000000000' || typeof text !== 'string' ||
      /[\x00-\x08\x0b-\x1f\x7f\ud800-\udfff]/u.test(text)) throw bad();
  const normalized = text.trim();
  if (!normalized || normalized.length > 500) throw bad();
  return {id:id.toLowerCase(),text:normalized};
}

async function guestGate(request: Request, env: Env, pcId: string, epoch: string): Promise<{gate:Gate;id:string}> {
  // Validate the small body before the shared signing verifier reads a copy.
  await readSignedBody(request, request.method === 'GET' ? 0 : 4096);
  const device = await requireDevice(request, env);
  if (device.id !== pcId) throw new HttpError(403, 'forbidden', 'Device identity mismatch');
  const player = await requirePlayer(request, env, device);
  if (player.role !== 'member') throw new HttpError(403, 'forbidden', 'Guest game session required');
  const socket = await liveSupportSocket(env, pcId);
  if (!socket || socket.epoch !== epoch || socket.credentialVersion !== device.credentials_version ||
      socket.tokenHash !== await requestBearerHash(request)) throw unavailable();
  // All chat mutations and reads recheck this gate within the relevant D1 statement. Both an
  // old guest token and an old WS epoch lose access, including during the race into this transaction.
  return { id:player.session_id, gate:{
    sql:`WITH ${clockSql}, eligible AS (
      SELECT ${threadProjection} ${sessionBase}
      JOIN device_state ds ON ds.pc_id=d.id
      JOIN user_tokens t ON t.session_id=s.id AND t.user_id=guest.id AND t.pc_id=d.id
      CROSS JOIN clock
      WHERE ${sessionValid} AND d.id=? AND s.id=? AND guest.id=? AND guest.auth_version=?
        AND t.token_hash=? AND t.auth_version=guest.auth_version AND t.expires_at>clock.now
        AND d.signing_secret IS NOT NULL AND d.ws_proof_required=1 AND d.credentials_version=?
        AND ds.connection_epoch=? AND ds.connection_credentials_version=d.credentials_version
        AND ds.connection_expires_at>clock.now
    )`,
    args:[pcId,player.session_id,player.id,player.auth_version,player.token_hash,device.credentials_version,epoch],
  }};
}

async function staffGate(request: Request, env: Env, id?: string): Promise<Gate> {
  const principal = await requireOperator(request, env);
  const cashier = principal.role === 'cashier';
  const hash = await requestBearerHash(request);
  const token = request.headers.get('authorization')!.slice('Bearer '.length);
  const at = Date.now();
  const [createdSince, usedSince] = consoleSessionCutoffs(token, applicationLogin(env), cashier, at);
  const maxAge = at-Date.parse(createdSince), maxIdle = at-Date.parse(usedSince);
  const query = cashier
    ? `SELECT 1 FROM cashiers actor JOIN cashier_tokens token ON token.cashier_id=actor.id`
    : `SELECT 1 FROM users actor JOIN admin_tokens token ON token.user_id=actor.id AND actor.role='admin'`;
  return {
    sql:`WITH ${clockSql}, staff_access AS (
      ${query} CROSS JOIN clock
      WHERE actor.id=? AND actor.auth_version=? AND token.token_hash=? AND token.auth_version=actor.auth_version
        AND actor.banned=0 AND actor.deleted_at IS NULL
        AND julianday(token.created_at)>julianday(clock.now)-?/86400000.0
        AND julianday(token.last_used_at)>julianday(clock.now)-?/86400000.0
    ), eligible AS (
      SELECT ${threadProjection} ${sessionBase}
      CROSS JOIN clock
      WHERE ${sessionValid} AND EXISTS(SELECT 1 FROM staff_access)
        AND EXISTS(SELECT 1 FROM support_chat_messages first
          WHERE first.session_id=s.id AND first.direction='guest' AND first.created_at>clock.cutoff)
        ${id ? 'AND s.id=?' : ''}
    )`,
    args:[principal.id,principal.auth_version,hash,maxAge,maxIdle,...(id ? [id] : [])],
  };
}

function history(env: Env, gate: Gate, id: string): D1PreparedStatement {
  return env.DB.prepare(`${gate.sql}, recent AS (
    SELECT m.seq,m.id,m.direction,m.text,m.created_at AS at
    FROM support_chat_messages m CROSS JOIN clock
    WHERE m.session_id=? AND m.created_at>clock.cutoff ORDER BY m.seq DESC LIMIT ${historyLimit}
  )
  SELECT e.id,e.pcId,e.number,r.id AS messageId,r.direction,r.text,r.at
  FROM eligible e LEFT JOIN recent r ON TRUE ORDER BY r.seq`).bind(...gate.args,id);
}

function transcript(rows: TranscriptRow[] | undefined): Transcript | null {
  const first = rows?.[0];
  if (!rows || !first) return null;
  return { id:first.id,pcId:first.pcId,number:first.number,messages:rows.flatMap(r => r.messageId === null
    ? [] : [{id:r.messageId,direction:r.direction,text:r.text,at:r.at}]) };
}

async function send(env: Env, gate: Gate, sessionId: string, direction: Direction, m: {id:string;text:string}) {
  // SQLite serializes INSERT + chronological window + current-session check. The same ID/text is
  // safe to retry; an ID submitted again with altered content cannot replace the original message.
  const data = await env.DB.batch([
    env.DB.prepare(`${gate.sql}
      INSERT INTO support_chat_messages(session_id,id,direction,text,created_at)
      SELECT e.id,?,?,?,clock.now FROM eligible e CROSS JOIN clock
      WHERE (SELECT count(*) FROM support_chat_messages recent
        WHERE recent.session_id=e.id AND recent.direction=? AND recent.created_at>clock.burst_window)<5
      ON CONFLICT(session_id,id) DO NOTHING`).bind(...gate.args,m.id,direction,m.text,direction),
    env.DB.prepare(`${gate.sql}
      SELECT m.text,m.direction FROM eligible e JOIN support_chat_messages m ON m.session_id=e.id
      CROSS JOIN clock WHERE m.id=? AND m.created_at>clock.cutoff`)
      .bind(...gate.args,m.id),
    // Preserve the latest non-expired guest line inside the same cap. Staff-only replies must not erase the call.
    env.DB.prepare(`${gate.sql}, guest_anchor AS (
      SELECT max(m.seq) AS seq FROM support_chat_messages m JOIN eligible e ON e.id=m.session_id
      CROSS JOIN clock WHERE m.direction='guest' AND m.created_at>clock.cutoff
    )
      DELETE FROM support_chat_messages WHERE seq IN (
        SELECT m.seq FROM support_chat_messages m JOIN eligible e ON e.id=m.session_id
        CROSS JOIN clock WHERE m.created_at<=clock.cutoff
        UNION
        SELECT seq FROM (
          SELECT m.seq FROM support_chat_messages m JOIN eligible e ON e.id=m.session_id
          WHERE m.seq<>coalesce((SELECT seq FROM guest_anchor),0)
          ORDER BY m.seq DESC LIMIT -1 OFFSET ${historyLimit-1}
        )
      )`).bind(...gate.args),
    history(env,gate,sessionId),
  ]);
  const thread = transcript(data[3]?.results as TranscriptRow[] | undefined);
  if (!thread) throw direction === 'guest' ? unavailable() : gone();
  const saved = data[1]?.results[0] as {text:string;direction:Direction} | undefined;
  if (!saved) throw new HttpError(429,'rateLimited','Too many messages. Wait a few seconds.');
  if (saved.direction !== direction || saved.text !== m.text) throw new HttpError(409,'conflict','Message identifier already used');
  return thread;
}

async function inbox(env: Env, gate: Gate): Promise<Response> {
  const {results} = await env.DB.prepare(`${gate.sql}
    SELECT e.id,e.pcId,e.number,max(m.created_at) AS latestAt,
      sum(CASE WHEN m.direction='guest' AND m.seq>coalesce(a.through_seq,0) THEN 1 ELSE 0 END) AS unreadCount
    FROM eligible e JOIN support_chat_messages m ON m.session_id=e.id
    LEFT JOIN support_chat_seen a ON a.session_id=e.id
    CROSS JOIN clock WHERE m.created_at>clock.cutoff
    GROUP BY e.id,e.pcId,e.number ORDER BY latestAt DESC,e.number LIMIT 5`).bind(...gate.args).all<InboxRow>();
  return json({threads:results},200,noStore);
}

async function markSeen(request: Request, env: Env, gate: Gate): Promise<Response> {
  const value = await readJson<Record<string,unknown>|null>(request,256);
  if (!value || Object.keys(value).length!==1 || !isUuid(value.throughId)) throw bad();
  const row = await env.DB.prepare(`${gate.sql}
    INSERT INTO support_chat_seen(session_id,through_seq)
    SELECT e.id,m.seq FROM eligible e JOIN support_chat_messages m ON m.session_id=e.id
    CROSS JOIN clock WHERE m.id=? AND m.direction='guest' AND m.created_at>clock.cutoff
    ON CONFLICT(session_id) DO UPDATE SET through_seq=max(support_chat_seen.through_seq,excluded.through_seq)
    RETURNING session_id`).bind(...gate.args,value.throughId.toLowerCase()).first();
  if (!row) throw gone();
  return new Response(null,{status:204,headers:noStore});
}

export async function handleSupportChat(request: Request, env: Env): Promise<Response|null> {
  if (!privateFeatures(env)) return null;
  const url = new URL(request.url);
  if (env.SURFACE === 'device') {
    const parts = guestPath.exec(url.pathname);
    const pcId=parts?.[1], epoch=parts?.[2];
    if (!pcId || !epoch) return null;
    if (url.search) throw bad();
    if (request.method !== 'POST' && request.method !== 'GET') throw new HttpError(405,'methodNotAllowed','Method not allowed');
    const {gate,id} = await guestGate(request,env,pcId,epoch);
    const thread = request.method === 'POST' ? await send(env,gate,id,'guest',decodeMessage(await readJson(request,4096)))
      : transcript((await history(env,gate,id).all<TranscriptRow>()).results);
    if (!thread) throw unavailable();
    return json({sessionId:thread.id,messages:thread.messages},200,noStore);
  }
  if (url.pathname === inboxPath) {
    if (request.method !== 'GET') throw new HttpError(405,'methodNotAllowed','Method not allowed');
    if (url.search) throw bad();
    return inbox(env,await staffGate(request,env));
  }
  const parts=threadPath.exec(url.pathname);
  const id=parts?.[1];
  if (!id) return null;
  if (url.search) throw bad();
  if (request.method !== 'POST' && (request.method !== 'GET' || parts[2]))
    throw new HttpError(405,'methodNotAllowed','Method not allowed');
  const gate = await staffGate(request,env,id);
  if (parts[2]) return markSeen(request,env,gate);
  const thread = request.method === 'POST' ? await send(env,gate,id,'staff',decodeMessage(await readJson(request,4096)))
    : transcript((await history(env,gate,id).all<TranscriptRow>()).results);
  if (!thread) throw gone();
  return json(thread,200,noStore);
}

export async function maintainSupportChat(env:Env) {
  if (env.SURFACE !== 'admin' || !privateFeatures(env)) return;
  // Admin's existing hourly scheduled event purges stale idle transcripts; reads also hide them immediately at 24h.
  await env.DB.prepare(`DELETE FROM support_chat_messages WHERE seq IN (
    SELECT seq FROM support_chat_messages WHERE created_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')
    ORDER BY created_at LIMIT 1000
  )`).run();
}
