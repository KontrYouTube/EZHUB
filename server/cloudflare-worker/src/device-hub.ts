import { DurableObject } from 'cloudflare:workers';
import { privateFeatures, type Env } from './env';
import { json } from './http';
import type { Connection, CommandRow, SupportSocket } from './realtime';
import { SUBPROTOCOL, MAX_FRAME, isTokenHash, isUuid, pushNames, commandFrame, recordAck } from './realtime';

type FeatureAttachment = Connection & { supportTokenHash?: string };

export class DeviceHub extends DurableObject<Env> {
  private connectionQueue:Promise<void>=Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx,env);
    ctx.blockConcurrencyWhile(async()=>{
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS connection (
        singleton INTEGER PRIMARY KEY CHECK (singleton=1), pc_id TEXT NOT NULL, epoch TEXT NOT NULL,
        expires_at TEXT NOT NULL, credential_version INTEGER NOT NULL)`);
    });
  }

  private current():Connection|null {
    const row=this.ctx.storage.sql.exec<{pc_id:string;epoch:string;expires_at:string;credential_version:number}>(
      'SELECT pc_id,epoch,expires_at,credential_version FROM connection WHERE singleton=1').toArray()[0];
    return row?{pcId:row.pc_id,epoch:row.epoch,expiresAt:row.expires_at,credentialVersion:row.credential_version}:null;
  }

  private async clear(connection:Connection):Promise<void> {
    const current=this.current();
    if (current?.epoch===connection.epoch) {
      this.ctx.storage.sql.exec('DELETE FROM connection WHERE singleton=1 AND epoch=?',connection.epoch);
      await this.ctx.storage.deleteAlarm();
    }
    await this.env.DB.prepare(`UPDATE device_state SET connection_epoch=NULL,connection_expires_at=NULL,
      connection_credentials_version=NULL,connection_updated_at=? WHERE pc_id=? AND connection_epoch=?`)
      .bind(new Date().toISOString(),connection.pcId,connection.epoch).run();
  }

  private wsFor(connection:Connection):WebSocket|null {
    return this.ctx.getWebSockets().find(ws=>{
      const a=ws.deserializeAttachment() as Connection|null;
      return a?.epoch===connection.epoch&&a.pcId===connection.pcId&&ws.readyState===WebSocket.OPEN;
    })??null;
  }

  private async validConnection():Promise<{connection:Connection,ws:WebSocket}|null> {
    const c=this.current();
    if (!c) return null;
    const ws=this.wsFor(c);
    const now=new Date().toISOString();
    if (!ws||c.expiresAt<=now) {
      try {ws?.close(4401,'connection expired');}catch{/* closing */}
      await this.clear(c);return null;
    }
    const row=await this.env.DB.prepare(`SELECT d.credentials_version, s.connection_epoch FROM devices d
      JOIN device_state s ON s.pc_id=d.id WHERE d.id=? AND d.deleted_at IS NULL AND d.approved=1 AND d.signing_secret IS NOT NULL`)
      .bind(c.pcId).first<{credentials_version:number;connection_epoch:string}>();
    // After the await a new connection may have replaced this one. Never touch its row.
    if (this.current()?.epoch!==c.epoch) return null;
    if (!row||row.credentials_version!==c.credentialVersion||row.connection_epoch!==c.epoch) {
      try {ws.close(4401,'credentials revoked');}catch{/* closing */}
      await this.clear(c);return null;
    }
    return {connection:c,ws};
  }

  async fetch(request:Request):Promise<Response> {
    const url=new URL(request.url);
    if (url.hostname!=='hub.internal') return new Response(null,{status:404});
    if (url.pathname==='/connect'&&request.method==='GET') {
      const next=this.connectionQueue.then(()=>this.upgrade(request));
      this.connectionQueue=next.then(()=>{},()=>{});
      return next;
    }
    if (url.pathname==='/close'&&request.method==='POST') {
      const c=this.current();
      if(c){try{this.wsFor(c)?.close(4401,'connection revoked');}catch{/* closing */}await this.clear(c);}
      return new Response(null,{status:204});
    }
    if (url.pathname==='/epoch'&&request.method==='GET') {
      const active=await this.validConnection();
      return json({epoch:active?.connection.epoch??null});
    }
    if (url.pathname==='/push'&&request.method==='POST') {
      const body=await request.json<{name:string;payload:unknown}>();
      if(!pushNames.has(body.name)||JSON.stringify(body.payload).length>32_768)return new Response(null,{status:400});
      const active=await this.validConnection();
      if(!active)return new Response(null,{status:409});
      active.ws.send(JSON.stringify({type:'push',id:crypto.randomUUID(),ts:new Date().toISOString(),name:body.name,payload:body.payload}));
      return new Response(null,{status:204});
    }
    if (url.pathname==='/support-chat/socket'&&request.method==='GET'&&privateFeatures(this.env)) {
      const active=await this.validConnection();
      const socket=active && this.featureSocket(active,'supportTokenHash');
      return socket ? json(socket) : new Response(null,{status:409});
    }
    if(url.pathname==='/command'&&request.method==='POST'){
      const body=await request.json<{commandId:string;epoch:string}>();
      const active=await this.validConnection();
      if(!active||body.epoch!==active.connection.epoch||!isUuid(body.commandId))return new Response(null,{status:409});
      const now=new Date().toISOString();
      const cmd=await this.env.DB.prepare(`SELECT id,kind,payload_json,issued_at,expires_at FROM device_commands
        WHERE pc_id=? AND id=? AND connection_epoch=? AND acked_at IS NULL AND expires_at>?
        AND EXISTS(SELECT 1 FROM device_state s WHERE s.pc_id=device_commands.pc_id AND s.connection_epoch=device_commands.connection_epoch)`)
        .bind(active.connection.pcId,body.commandId,body.epoch,now).first<CommandRow>();
      if(!cmd||this.current()?.epoch!==body.epoch)return new Response(null,{status:409});
      active.ws.send(JSON.stringify(commandFrame(cmd)));
      await this.env.DB.prepare('UPDATE device_commands SET delivered_at=COALESCE(delivered_at,?) WHERE id=? AND pc_id=? AND connection_epoch=?')
        .bind(now,cmd.id,active.connection.pcId,body.epoch).run();
      return new Response(null,{status:204});
    }
    return new Response(null,{status:404});
  }


  private featureSocket(active: { connection: Connection; ws: WebSocket }, key:'supportTokenHash'): SupportSocket | null {
    const { connection, ws } = active;
    if (this.current()?.epoch !== connection.epoch || ws.readyState !== WebSocket.OPEN ||
        Date.parse(connection.expiresAt) <= Date.now()) return null;
    const attachment = ws.deserializeAttachment() as FeatureAttachment | null;
    const tokenHash=attachment?.[key];
    return attachment?.epoch === connection.epoch && isTokenHash(tokenHash)
      ? { epoch: connection.epoch, credentialVersion: connection.credentialVersion, tokenHash }
      : null; // Legacy/unsigned sockets are never eligible.
  }

  private async upgrade(request:Request):Promise<Response>{
    const pcId=request.headers.get('X-Club-Pc');
    const expiresAt=request.headers.get('X-Club-Expires');
    const credentialVersion=Number(request.headers.get('X-Club-Credentials-Version'));
    const signedProof=request.headers.get('X-Club-Signed-Proof')==='1';
    const supportTokenHash=request.headers.get('X-Club-Support-Token-Hash');
    if(!isUuid(pcId)||!expiresAt||!Number.isFinite(Date.parse(expiresAt))||Date.parse(expiresAt)<=Date.now()||
      !Number.isSafeInteger(credentialVersion)||credentialVersion<=0||
      request.headers.get('Upgrade')?.toLowerCase()!=='websocket'||
      request.headers.get('Sec-WebSocket-Protocol')!==SUBPROTOCOL)return new Response(null,{status:401});
    const now=new Date().toISOString();
    const epoch=crypto.randomUUID();
    const c:Connection={pcId,epoch,expiresAt:new Date(expiresAt).toISOString(),credentialVersion};
    // Guard credential revocation and opt-in after Worker authentication. For signed sockets the new
    // epoch and mandatory-proof marker commit in one D1 transaction. A failure before the transaction
    // leaves legacy unchanged; after it, validConnection/recordAck reject the old epoch even if the DO
    // fails before accepting or storing the new WebSocket. Never commit the marker alone.
    const save=this.env.DB.prepare(`INSERT INTO device_state(pc_id,connection_epoch,connection_expires_at,
      connection_updated_at,connection_credentials_version)
      SELECT id,?,?,?,credentials_version FROM devices WHERE id=? AND deleted_at IS NULL AND approved=1 AND signing_secret IS NOT NULL AND credentials_version=? AND (ws_proof_required=0 OR ?=1)
      ON CONFLICT(pc_id) DO UPDATE SET connection_epoch=excluded.connection_epoch,
      connection_expires_at=excluded.connection_expires_at,connection_updated_at=excluded.connection_updated_at,
      connection_credentials_version=excluded.connection_credentials_version`)
      .bind(epoch,c.expiresAt,now,pcId,credentialVersion,signedProof?1:0);
    const saved=signedProof?(await this.env.DB.batch([save,this.env.DB.prepare(`UPDATE devices SET ws_proof_required=1
      WHERE id=? AND ws_proof_required=0 AND credentials_version=? AND approved=1 AND deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM device_state s WHERE s.pc_id=devices.id AND s.connection_epoch=? AND s.connection_credentials_version=devices.credentials_version)`)
      .bind(pcId,credentialVersion,epoch)]))[0]:await save.run();
    if(Number(saved?.meta.changes??0)!==1)return new Response(null,{status:401});
    const pair=new WebSocketPair();
    const client=pair[0];
    const server=pair[1];
    for(const old of this.ctx.getWebSockets()){try{old.close(1000,'replaced');}catch{/* closing */}}
    this.ctx.storage.sql.exec(`INSERT INTO connection(singleton,pc_id,epoch,expires_at,credential_version) VALUES(1,?,?,?,?)
      ON CONFLICT(singleton) DO UPDATE SET pc_id=excluded.pc_id,epoch=excluded.epoch,
      expires_at=excluded.expires_at,credential_version=excluded.credential_version`,
      c.pcId,c.epoch,c.expiresAt,c.credentialVersion);
    this.ctx.acceptWebSocket(server);
    const attachment:FeatureAttachment={...c,
      ...(signedProof&&isTokenHash(supportTokenHash)?{supportTokenHash}:{}),
    };
    server.serializeAttachment(attachment);
    if(attachment.supportTokenHash)server.send(JSON.stringify({type:'supportChatReady',epoch}));
    // No interval pings: a hibernatable socket remains idle between standard WS keepalive and signed REST
    // heartbeats. An alarm only bounds token lifetime and never wakes idle connections every few seconds.
    await this.ctx.storage.setAlarm(Date.parse(c.expiresAt));
    return new Response(null,{status:101,webSocket:client,headers:{'Sec-WebSocket-Protocol':SUBPROTOCOL}});
  }

  async webSocketMessage(ws:WebSocket,message:string|ArrayBuffer):Promise<void>{
    if(typeof message!=='string'||message.length>MAX_FRAME||new TextEncoder().encode(message).length>MAX_FRAME){ws.close(1009,'frame too large');return;}
    const a=ws.deserializeAttachment() as Connection|null;
    if(!a||a.epoch!==this.current()?.epoch||Date.parse(a.expiresAt)<=Date.now()){ws.close(4401,'connection expired');return;}
    let frame:{type?:string;ack?:{id?:string};id?:string};
    try{frame=JSON.parse(message);}catch{return;}
    if(frame.type==='ack'&&frame.ack&&isUuid(frame.ack.id)){
      const active=await this.validConnection();
      if(active?.connection.epoch===a.epoch) await recordAck(this.env,a.pcId,a.epoch,frame.ack.id,frame.ack);
    }
    // Events are diagnostic only. The signed REST telemetry endpoint is the durable data path, not arbitrary
    // websocket payloads. Client-sent command/push frames are ignored.
  }

  async webSocketClose(ws:WebSocket):Promise<void>{
    const a=ws.deserializeAttachment() as Connection|null;
    if(a)await this.clear(a);
  }
  async webSocketError(ws:WebSocket):Promise<void>{
    const a=ws.deserializeAttachment() as Connection|null;
    if(a)await this.clear(a);
  }
  async alarm():Promise<void>{
    const c=this.current();
    if(!c)return;
    if(Date.parse(c.expiresAt)>Date.now()){await this.ctx.storage.setAlarm(Date.parse(c.expiresAt));return;}
    try{this.wsFor(c)?.close(4401,'token expired');}catch{/* closing */}
    await this.clear(c);
  }
}
