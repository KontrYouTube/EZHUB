import type { Env } from './env';

export const SUBPROTOCOL = 'clubshell.v1';
export const FRESH_MS = 120_000;
export const MAX_FRAME = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}
export const isTokenHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export type SupportSocket = { epoch: string; credentialVersion: number; tokenHash: string };
export type Connection = { pcId: string; epoch: string; expiresAt: string; credentialVersion: number };
export type CommandRow = { id: string; kind: string; payload_json: string | null; issued_at: string; expires_at: string };
type Ack = { ok: boolean; error?: {code: string; message: string}; result?: unknown };
type PushName = 'userRevoked'|'sessionUpdated'|'pcStatusChanged'|'notification';
export const pushNames = new Set<string>(['userRevoked','sessionUpdated','pcStatusChanged','notification']);
const commandKinds = new Set(['lock','unlock','message','reboot','shutdown']);

function stub(env: Env, pcId: string) {
  if (!isUuid(pcId)) throw new Error('Invalid PC identity');
  return env.HUB.get(env.HUB.idFromName(pcId.toLowerCase()));
}
function internal(env: Env, pcId: string, path: string, body?: unknown): Promise<Response> {
  return stub(env,pcId).fetch(new Request('https://hub.internal' + path, body === undefined
    ? { method: 'GET' }
    : { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) }));
}

// This is invoked only after the Worker has verified the agent access token and any signed proof. Never forward untrusted
// client headers into the internal Durable Object authorization envelope.
export async function upgradeDeviceSocket(env: Env, device: {
  id: string; credentials_version: number; token_expires_at: string
}, signedProof: boolean, supportTokenHash?: string): Promise<Response> {
  const headers = new Headers({
    Upgrade: 'websocket',
    'Sec-WebSocket-Protocol': SUBPROTOCOL,
    'X-Club-Pc': device.id,
    'X-Club-Credentials-Version': String(device.credentials_version),
    'X-Club-Expires': device.token_expires_at,
    'X-Club-Signed-Proof': signedProof?'1':'0',
    ...(supportTokenHash ? { 'X-Club-Support-Token-Hash': supportTokenHash } : {}),
  });
  // Cloudflare's fetch reaches a per-PC DO via the Worker binding, not a public endpoint.
  return stub(env,device.id).fetch(new Request('https://hub.internal/connect', {method: 'GET', headers}));
}

export async function liveEpoch(env: Env, pcId: string): Promise<string|null> {
  try {
    const res = await internal(env, pcId, '/epoch');
    if (!res.ok) return null;
    const data = await res.json<{epoch: string | null}>();
    return isUuid(data.epoch) ? data.epoch : null;
  } catch {
    return null; // Fail closed when the WS connection cannot be independently verified.
  }
}

export async function closeDeviceSocket(env: Env, pcId: string): Promise<void> {
  await internal(env, pcId, '/close', {});
}

export async function sendPush(env: Env, pcId: string, name: PushName, payload: unknown): Promise<boolean> {
  if (!pushNames.has(name) || JSON.stringify(payload).length > 32_768) return false;
  try { return (await internal(env, pcId, '/push', {name,payload})).ok; }
  catch { return false; }
}
export async function deliverCommand(env:Env,pcId:string,commandId:string,epoch:string):Promise<boolean> {
  try { return (await internal(env,pcId,'/command',{commandId,epoch})).ok; }
  catch { return false; }
}

export function commandFrame(row: CommandRow) {
  if (!commandKinds.has(row.kind)) throw new Error('Unsupported command');
  return {type:'command',id:row.id,ts:row.issued_at,name:row.kind,
    payload:row.payload_json ? JSON.parse(row.payload_json) : null,expiresAt:row.expires_at};
}

// Persist only a bounded acknowledgement for this exact PC/epoch/command. A foreign or stale acknowledgement
// cannot alter another command; duplicate acknowledgements are harmless.
export function sanitizeAck(value:unknown):Ack|null {
  if (typeof value !== 'object' || value === null) return null;
  const data = value as Record<string,unknown>;
  if (typeof data.ok !== 'boolean') return null;
  const ack:Ack = {ok:data.ok};
  if (data.error && typeof data.error === 'object') {
    const err = data.error as Record<string,unknown>;
    if (typeof err.code === 'string' && typeof err.message === 'string') {
      ack.error = {code:err.code.slice(0,80),message:err.message.slice(0,500)};
    }
  }
  if (data.result && typeof data.result === 'object') {
    const r = data.result as Record<string,unknown>;
    const safe:Record<string,string> = {};
    for (const key of ['deliveredAt','ackedAt','scheduledAt']) {
      if (typeof r[key] === 'string' && r[key].length <= 64 && Number.isFinite(Date.parse(r[key]))) safe[key]=r[key];
    }
    if (Object.keys(safe).length) ack.result=safe;
  }
  return ack;
}
export async function recordAck(env:Env,pcId:string,epoch:string,id:string,value:unknown):Promise<boolean> {
  const ack=sanitizeAck(value);
  if (!isUuid(id)||!isUuid(epoch)||!ack) return false;
  const now=new Date().toISOString();
  const result=await env.DB.prepare(`
    UPDATE device_commands SET acked_at=COALESCE(acked_at,?), ack_json=COALESCE(ack_json,?)
    WHERE id=? AND pc_id=? AND connection_epoch=? AND expires_at>=?
    AND EXISTS(SELECT 1 FROM device_state s WHERE s.pc_id=? AND s.connection_epoch=? AND s.connection_expires_at>?)
  `).bind(now,JSON.stringify(ack),id,pcId,epoch,now,pcId,epoch,now).run();
  return Number(result.meta.changes??0)>0;
}

export async function liveSupportSocket(env: Env, pcId: string): Promise<SupportSocket | null> {
  try {
    const response = await internal(env, pcId, '/support-chat/socket');
    if (!response.ok) return null;
    const socket = await response.json<SupportSocket>();
    return isUuid(socket?.epoch) && isTokenHash(socket.tokenHash) && Number.isSafeInteger(socket.credentialVersion) ? socket : null;
  } catch { return null; }
}
