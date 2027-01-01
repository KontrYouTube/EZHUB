import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { DownloadStore, publicRow } from '../src/downloads-store.ts';

function fixture(flexible=false) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../migrations/0001_auth.sql',import.meta.url),'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0002_device.sql',import.meta.url),'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0003_club.sql',import.meta.url),'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0004_downloads.sql',import.meta.url),'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0008_cashiers.sql',import.meta.url),'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0009_account_lifecycle.sql',import.meta.url),'utf8'));
  const now='2026-12-26T00:00:00.000Z', until='2026-12-26T00:02:00.000Z';
  sqlite.prepare('INSERT INTO devices(id,hwid,machine_name,number,approved,credentials_version) VALUES(?,?,?,?,?,?)').run('pc','hw','EZ5',5,1,7);
  sqlite.prepare('INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)').run('user','ez5','member','EZ5');
  sqlite.prepare('INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)').run('admin','admin','admin','ADMIN');
  sqlite.prepare('INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES(?,?,?,?)').run('session','pc','user',now);
  sqlite.prepare('INSERT INTO user_tokens(token_hash,user_id,pc_id,session_id,auth_version,expires_at) VALUES(?,?,?,?,?,?)').run('token','user','pc','session',1,'2026-12-27T00:00:00.000Z');
  sqlite.prepare('INSERT INTO device_state(pc_id,status,connection_epoch,connection_expires_at,last_heartbeat_at,connection_credentials_version) VALUES(?,?,?,?,?,?)').run('pc','busy','epoch',until,now,7);
  sqlite.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run('web-token','admin',1,now,now);
  const db = {
    prepare(sql) {
      let params=[];
      const run=()=> {
        const stmt=sqlite.prepare(sql);
        const read = /RETURNING|\bSELECT\b/i.test(sql) && !/^\s*INSERT INTO download_request_events/i.test(sql);
        const results= read ? stmt.all(...params) : (stmt.run(...params),[]);
        return {results,success:true};
      };
      return {bind(...values){params=values;return this},first:async()=>run().results[0]??null,all:async()=>run(),run:async()=>run(),execute:run};
    },
    async batch(stmts){sqlite.exec('BEGIN');try{const out=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}
  };
  const store = new DownloadStore(db,flexible);
  const input={id:'request',pc_id:'pc',pc_name:'EZ5',pc_number:5,user_id:'user',username:'ez5',session_id:'session',
    login_token_hash:'token',connection_epoch:'epoch',credential_version:7,auth_version:1,fingerprint:'a'.repeat(64),
    file_name:'example.txt',extension:'txt',size_bytes:null,domain:'example.com',lan_ipv4:null,tailscale_ipv4:null};
  return {sqlite,store,input,now,until,player:{pcId:'pc',userId:'user',sessionId:'session',token:'token',version:7,authVersion:1},admin:{id:'admin',authVersion:1,token:'web-token'}};
}

test('approval consumed exactly once; result write-once; public response omits secrets', async()=>{
  const {sqlite,store,input,now,player,admin}=fixture();
  const row=await store.create(input,now);
  assert.equal(row.status,'pending');
  assert.equal(await store.create(input,now),null);
  assert.equal(await store.consume(row,'x'.repeat(64),player,'epoch',now),null);
  const approved=await store.decide(row,'approved',admin,'epoch',now);
  assert.equal(approved.status,'approved');
  const results=await Promise.all([store.consume(approved,input.fingerprint,player,'epoch',now),store.consume(approved,input.fingerprint,player,'epoch',now)]);
  assert.equal(results.filter(Boolean).length,1);
  const consumed=results.find(Boolean); assert.equal(consumed.status,'consumed');
  const result=await store.result(consumed,'completed',42,player,'epoch',now);
  assert.equal(result.result_status,'completed');
  assert.equal(await store.result(consumed,'failed',null,player,'epoch',now),null);
  const publicValue=publicRow(result);
  assert.equal(publicValue.resultBytes,42);
  for(const field of ['fingerprint','loginTokenHash','connectionEpoch','authVersion','credentialVersion','url']) assert.equal(field in publicValue,false);
  assert.deepEqual(sqlite.prepare('SELECT action FROM download_request_events ORDER BY rowid').all().map(r=>r.action),['pending','approved','consumed','downloadCompleted']);
});

test('new token, socket replacement, expiry and disabled admin never authorize', async()=>{
  const {sqlite,store,input,now,player,admin}=fixture();
  let row=await store.create(input,now);
  sqlite.prepare('UPDATE users SET banned=1 WHERE id=?').run('admin');
  assert.equal(await store.decide(row,'approved',admin,'epoch',now),null);
  sqlite.prepare('UPDATE users SET banned=0 WHERE id=?').run('admin');
  row=await store.decide(row,'approved',admin,'epoch',now);
  assert.equal(await store.consume(row,input.fingerprint,{...player,token:'wrong'},'epoch',now),null);
  sqlite.prepare('UPDATE device_state SET connection_epoch=? WHERE pc_id=?').run('replacement','pc');
  assert.equal(await store.consume(row,input.fingerprint,player,'epoch',now),null);
  const cancelled=await store.reconcile(row,'replacement',now);
  assert.equal(cancelled.status,'cancelled');
  sqlite.prepare('UPDATE device_state SET connection_epoch=? WHERE pc_id=?').run('epoch','pc');
  const second=await store.create({...input,id:'second'},now);
  const expired=await store.reconcile(second,'epoch','2026-12-26T00:02:00.000Z');
  assert.equal(expired.status,'expired');
  assert.equal(await store.decide(expired,'approved',admin,'epoch',now),null);
});

test('same pending capability never survives logout, role/token revocation, or locked device', async()=>{
  const {sqlite,store,input,now,player,admin}=fixture();
  let row=await store.create(input,now);
  row=await store.decide(row,'approved',admin,'epoch',now);
  sqlite.prepare('UPDATE user_tokens SET token_hash=? WHERE user_id=?').run('new-token','user');
  assert.equal(await store.consume(row,input.fingerprint,player,'epoch',now),null);
  assert.equal((await store.reconcile(row,'epoch',now)).status,'cancelled');
  const nextInput={...input,id:'second',login_token_hash:'new-token'};
  let next=await store.create(nextInput,now);
  const player2={...player,token:'new-token'};
  const wrong={...player2,pcId:'other'};
  assert.equal(await store.cancel(next,wrong,'epoch',now),null);
  assert.equal(await store.decide(next,'approved',admin,'epoch',now,wrong),null);
  next=await store.decide(next,'approved',{id:admin.id,authVersion:1},'epoch',now,player2);
  assert.equal(next.status,'approved');
  sqlite.prepare("UPDATE device_state SET status='locked' WHERE pc_id=?").run('pc');
  assert.equal(await store.consume(next,nextInput.fingerprint,player2,'epoch',now),null);
  assert.equal((await store.reconcile(next,'epoch',now)).status,'cancelled');
});

test('transfer result remains valid after grant TTL with fresh same socket; canceled/denied never consume', async()=>{
  const {sqlite,store,input,now,player,admin}=fixture();
  const denied=await store.decide(await store.create(input,now),'denied',admin,'epoch',now);
  assert.equal(denied.status,'denied');
  assert.equal(await store.consume(denied,input.fingerprint,player,'epoch',now),null);
  const canceled=await store.cancel(await store.create({...input,id:'second'},now),player,'epoch',now);
  assert.equal(canceled.status,'cancelled');
  assert.equal(await store.consume(canceled,input.fingerprint,player,'epoch',now),null);
  const approved=await store.decide(await store.create({...input,id:'third'},now),'approved',admin,'epoch',now);
  const consumed=await store.consume(approved,input.fingerprint,player,'epoch',now);
  const after='2026-12-26T00:02:01.000Z';
  sqlite.prepare('UPDATE device_state SET connection_expires_at=?,last_heartbeat_at=? WHERE pc_id=?').run('2026-12-26T00:15:00.000Z',after,'pc');
  assert.equal((await store.result(consumed,'completed',16,player,'epoch',after)).result_status,'completed');
});

test('active and per-minute creation limits are checked within the insert', async()=>{
  const {store,input,now,player}=fixture();
  for(let i=0;i<5;i++)assert.ok(await store.create({...input,id:'r'+i},now));
  assert.equal(await store.create({...input,id:'overflow'},now),null);
  assert.equal(await store.rateLimited(input,now),true);
  for(let i=0;i<5;i++)assert.ok(await store.cancel(await store.get('r'+i),player,'epoch',now));
  for(let i=5;i<15;i++){const row=await store.create({...input,id:'r'+i},now);assert.ok(row);await store.cancel(row,player,'epoch',now);}
  assert.equal(await store.create({...input,id:'rate-overflow'},now),null);
  assert.equal(await store.rateLimited(input,now),true);
});
test('account identity is independent of assigned EZ seat but pending or reassigned devices cannot authorize', async()=>{
  const {sqlite,store,input,now,player,admin}=fixture();
  sqlite.prepare("UPDATE users SET username='ez1' WHERE id='user'").run();
  const alternate={...input,username:'ez1'};
  const row=await store.create(alternate,now);
  assert.ok(row);
  const approved=await store.decide(row,'approved',admin,'epoch',now);
  assert.ok(approved);
  assert.equal(await store.consume(approved,input.fingerprint,{...player,pcId:'other'},'epoch',now),null);
  sqlite.prepare("UPDATE devices SET number=1000 WHERE id='pc'").run();
  assert.equal(await store.consume(approved,input.fingerprint,player,'epoch',now),null);
  assert.equal(await store.create({...alternate,id:'unassigned',pc_number:1000},now),null);
});


test('cashier web token can decide a pending request; no token or revoked role cannot',async()=>{
 const {sqlite,store,input,now}=fixture();
 sqlite.prepare('INSERT INTO cashiers(id,username,password_hash,display_name) VALUES(?,?,?,?)').run('cash','cash.demo','fixture-hash','Cashier');
 sqlite.prepare('INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run('cash-web-token','cash',1,now,now);
 const row=await store.create(input,now);
 assert.ok(row);
 assert.equal(await store.decide(row,'approved',{id:'cash',authVersion:1,cashier:true},'epoch',now),null);
 assert.equal(await store.decide(row,'approved',{id:'cash',authVersion:1,cashier:true,token:'wrong'},'epoch',now),null);
 const result=await store.decide(row,'approved',{id:'cash',authVersion:1,cashier:true,token:'cash-web-token'},'epoch',now);
 assert.equal(result.status,'approved');assert.equal(result.decision_by,'cashier');
 assert.equal(sqlite.prepare("SELECT actor_id FROM download_request_events WHERE action='approved'").get().actor_id,'cash');
 const next=await store.create({...input,id:'request2'},now);
 sqlite.prepare('UPDATE cashiers SET banned=1 WHERE id=?').run('cash');
 assert.equal(await store.decide(next,'denied',{id:'cash',authVersion:1,cashier:true,token:'cash-web-token'},'epoch',now),null);
 sqlite.close();
});

test('flexible accounts authorize approved member and secondary admin with exact same session and token guards',async()=>{
 const {sqlite,store,input,now,player,admin}=fixture(true);
 sqlite.prepare("UPDATE users SET username='member.extra' WHERE id='user'").run();
 sqlite.prepare("INSERT INTO users(id,username,role,display_name) VALUES('secondary','admin.extra','admin','Other admin')").run();
 sqlite.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run('secondary-token','secondary',1,now,now);
 const row=await store.create({...input,username:'member.extra'},now);
 assert.equal(row.status,'pending');
 const secondary={id:'secondary',authVersion:1,token:'secondary-token'};
 assert.equal(await store.decide(row,'approved',{...secondary,token:'wrong'},'epoch',now),null);
 const approved=await store.decide(row,'approved',secondary,'epoch',now);
 assert.equal(approved.status,'approved');
 assert.equal((await store.consume(approved,input.fingerprint,player,'epoch',now)).status,'consumed');
});

test('download history sorts mixed timestamp formats by actual time',async()=>{
 const {sqlite,store,input,now}=fixture();
 for(const id of ['older','newer','middle'])assert.ok(await store.create({...input,id},now));
 const update=sqlite.prepare('UPDATE download_requests SET created_at=?,expires_at=? WHERE id=?');
 update.run('2026-12-26T23:55:00+05:00','2026-12-26T23:57:00+05:00','older');
 update.run('2026-12-26 20:00:00','2026-12-26 20:02:00','newer');
 update.run('2026-12-26T19:00:00Z','2026-12-26T19:02:00Z','middle');
 assert.deepEqual((await store.list()).map(x=>x.id),['newer','middle','older']);
});
