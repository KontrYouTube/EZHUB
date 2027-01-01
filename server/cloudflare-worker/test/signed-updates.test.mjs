import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare,convertV4MiniflareOptions } from 'miniflare';
import { createHash,createHmac,generateKeyPairSync,pbkdf2Sync,randomBytes,randomUUID,sign,constants } from 'node:crypto';
import { readdirSync,readFileSync } from 'node:fs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const passwordHash=p=>{const salt=randomBytes(16);return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(p,salt,210000,32,'sha256').toString('base64');};
const CHUNK=4*1024*1024;

test('signed KV releases require verified publishing, bounded chunks, explicit per-PC idle apply and version-safe status',{timeout:120000},async()=>{
 const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
 const publisher=generateKeyPairSync('rsa',{modulusLength:3072}),publisherPem=publisher.publicKey.export({type:'spki',format:'pem'}),publisherId=sha(publisher.publicKey.export({type:'spki',format:'der'}));
 const pss=raw=>sign('sha256',raw,{key:publisher.privateKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64');
 const secondary=generateKeyPairSync('rsa',{modulusLength:3072}),secondaryPem=secondary.publicKey.export({type:'spki',format:'pem'}),secondaryId=sha(secondary.publicKey.export({type:'spki',format:'der'}));
 const secondarySigner={id:secondaryId,sign:raw=>sign('sha256',raw,{key:secondary.privateKey,padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32}).toString('base64')};
 const legacy='fixture-legacy-'+randomUUID(),adminHost='admin.localhost',deviceHost='device.localhost',origin='https://'+adminHost;
 const shared={MODE:'production',FLEXIBLE_ACCOUNTS:'1',PRIVATE_FEATURES:'1',CASHIERS_ENABLED:'1',ADMIN_LOGIN_MODE:'application',DEVICE_HOST:deviceHost,ADMIN_HOST:adminHost,ADMIN_ORIGIN:origin,CLUB_ID:randomUUID(),CLUB_KEY_HASH:sha(legacy),JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey,UPDATE_PUBLIC_KEY:publisherPem,UPDATE_SECONDARY_PUBLIC_KEY:secondaryPem,UPDATE_SECONDARY_KEY_ID:secondaryId,UPDATE_INSTALL_ENABLED:'1',UPDATE_RETENTION_ENABLED:'1'};
 const stageShared={...shared};delete stageShared.UPDATE_INSTALL_ENABLED;const noStorageShared={...stageShared};delete noStorageShared.UPDATE_PUBLIC_KEY;
 const common={script:compiled.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:randomUUID()},kvNamespaces:{UPDATE_KV:randomUUID()}};const noStorageCommon={...common};delete noStorageCommon.kvNamespaces;
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {...common,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
  {...common,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
  {...common,name:'admin-stageonly',bindings:{...stageShared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
  {...common,name:'device-stageonly',bindings:{...stageShared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
  {...noStorageCommon,name:'admin-disabled',bindings:{...noStorageShared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
  {...noStorageCommon,name:'device-disabled',bindings:{...noStorageShared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
 ]}));
 try{
  const db=await mf.getD1Database('DB','device'),kv=await mf.getKVNamespace('UPDATE_KV','device');
  for(const f of readdirSync('migrations-production').filter(f=>f.endsWith('.sql')).sort()){
   const statements=readFileSync('migrations-production/'+f,'utf8').split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean);
   await db.batch(statements.map(s=>db.prepare(s)));
  }
  const adminId=randomUUID(),cashierId=randomUUID(),playerId=randomUUID();
  await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(adminId,'admin','admin',passwordHash('Fixture-Admin'),'Admin').run();
  await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(playerId,'ez1','member',passwordHash('Fixture-Player'),'Player').run();
  await db.prepare('INSERT INTO cashiers(id,username,login_name,password_hash,display_name) VALUES(?,?,?,?,?)').bind(cashierId,'cashier.fixture','cashier.fixture',passwordHash('Fixture-Cashier'),'Cashier').run();
  const pcIds=Array.from({length:4},()=>randomUUID());
  for(let i=0;i<4;i++)await db.prepare('INSERT INTO devices(id,hwid,machine_name,number,approved,agent_version,shell_version) VALUES(?,?,?,?,1,?,?)').bind(pcIds[i],'hw-'+i,'EZ'+(i+1),i+1,i===2?'1.0.41':'1.0.42',i===3?'1.0.99':'1.0.42').run();
  const aa=await mf.getWorker('admin'),da=await mf.getWorker('device'),stageAdmin=await mf.getWorker('admin-stageonly'),stageDevice=await mf.getWorker('device-stageonly'),disabledAdmin=await mf.getWorker('admin-disabled'),disabledDevice=await mf.getWorker('device-disabled');
  const ar='/api/v1/admin/update-releases',dr='/api/v1/releases',reg='/api/v1/agents/register';
  const send=async(worker,path,method='GET',data,headers={})=>{
   const body=data===undefined?undefined:Buffer.isBuffer(data)?data:typeof data==='string'?data:JSON.stringify(data);const admin=worker===aa||worker===stageAdmin||worker===disabledAdmin;
   return worker.fetch((admin?origin:'https://'+deviceHost)+path,{method,headers:{...(admin?{origin,'CF-Connecting-IP':'203.0.113.8'}:{}),...(body!==undefined?{'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'}:{}),...headers},...(body===undefined?{}:{body})});
  };
  const expect=async(resp,status)=>{const body=await resp.text();assert.equal(resp.status,status,body.slice(0,350));return body?JSON.parse(body):null;};
  const a=await expect(await send(aa,'/api/v1/admin/private-login','POST',{username:'admin',password:'Fixture-Admin'}),200);
  const c=await expect(await send(aa,'/api/v1/admin/private-login','POST',{username:'cashier.fixture',password:'Fixture-Cashier'}),200);
  const admin={Authorization:'Bearer '+a.token},cashier={Authorization:'Bearer '+c.token};
  const d=[];
  for(let i=0;i<4;i++)d.push(await expect(await send(da,reg,'POST',{hwid:'hw-'+i,machineName:'EZ'+(i+1),agentVersion:i===2?'1.0.41':'1.0.42',ipAddress:'192.0.2.22',macAddress:'00:00:00:00:00:01',hardware:{}},{'X-Club-Key':legacy}),200));
  let timestamp=Math.floor(Date.now()/1000);
  const signed=(agent,path,method,body)=>{const ts=String(timestamp++),raw=body===undefined?'':typeof body==='string'?body:JSON.stringify(body);return {Authorization:'Bearer '+agent.accessToken,'X-Timestamp':ts,'X-Signature':createHmac('sha256',Buffer.from(agent.signingSecret,'base64')).update(ts+method+path+sha(raw)).digest('hex')};};
  const agentCall=(i,path,method='GET',body)=>send(da,path,method,body,signed(d[i],path,method,body));
  const makeRelease=(version,bytes,extra={},signer={id:publisherId,sign:pss})=>{
   const chunks=[];for(let off=0;off<bytes.length;off+=CHUNK)chunks.push(bytes.subarray(off,off+CHUNK));
   const manifest={schema:1,version,component:'agent',channel:'stable',size:bytes.length,sha256:sha(bytes),packageSignature:signer.sign(bytes),chunkSize:CHUNK,chunkSha256:chunks.map(sha),publishedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400000).toISOString(),publisherKeyId:signer.id,releaseNotes:'Fixture update',...extra};
   const raw=Buffer.from(JSON.stringify(manifest)),envelope={signedManifest:raw.toString('base64'),manifestSignature:signer.sign(raw)};
   return {manifest,id:sha(raw),envelope,chunks};
  };
  const create=r=>send(aa,ar,'POST',r.envelope,admin);
  const upload=(r,i,bytes=r.chunks[i])=>send(aa,ar+'/'+r.id+'/chunks/'+i,'PUT',bytes,admin);
  const action=(r,kind,pcIds)=>send(aa,ar+'/'+r.id+'/'+kind,'POST',pcIds?{pcIds}:{},admin);
  const stat=(r,i,state,more={})=>agentCall(i,dr+'/'+r.id+'/status','POST',{state,...more});
  const current=(i,version='1.0.42')=>agentCall(i,dr+'/current?current='+version);
  const chunk=(r,i,index)=>agentCall(i,dr+'/'+r.id+'/chunks/'+index);
  await expect(await send(aa,ar),401);
  await expect(await send(aa,ar,'GET',undefined,cashier),401);
  const start=await expect(await send(aa,ar,'GET',undefined,admin),200);assert.equal(start.enabled,true);assert.equal(start.canApply,true);assert.equal(start.items.length,0);
  assert.equal((await expect(await send(stageAdmin,ar,'GET',undefined,admin),200)).canApply,false);
  const disabled=await expect(await send(disabledAdmin,ar,'GET',undefined,admin),200);assert.equal(disabled.enabled,false);assert.equal(disabled.canApply,false);assert.deepEqual(disabled.items,[]);
  const disabledCurrentPath=dr+'/current?current=1.0.42';
  await expect(await send(disabledDevice,disabledCurrentPath,'GET',undefined,signed(d[0],disabledCurrentPath,'GET')),204);
assert.equal(start.maxReleaseBytes,128*1024*1024);
  const rel=makeRelease('1.0.43',randomBytes(CHUNK+321));
  await expect(await send(disabledAdmin,ar,'POST',rel.envelope,admin),503);
  await expect(await send(aa,ar,'POST',rel.envelope,cashier),401);
  await expect(await send(aa,ar,'POST',{...rel.envelope,manifestSignature:randomBytes(384).toString('base64')},admin),403);
  await expect(await create(makeRelease('1.0.43',Buffer.from('x'),{url:'https://example.invalid/unsigned.msi'})),400);
  await expect(await create(makeRelease('1.0.43',Buffer.from('x'),{component:'shell'})),400);
  await expect(await create(makeRelease('1.0.43',Buffer.from('x'),{publisherKeyId:'f'.repeat(64)})),400);
  await expect(await create(makeRelease('1.0.43',Buffer.from('x'),{expiresAt:new Date(Date.now()+91*86400000).toISOString()})),400);
  const draft=await expect(await create(rel),200);assert.equal(draft.item.id,rel.id);assert.equal(draft.item.status,'draft');assert.equal(draft.item.chunkCount,2);
  assert.equal((await expect(await create(rel),200)).item.id,rel.id);
  await expect(await action(rel,'finalize'),409);
  await expect(await action(rel,'targets',[pcIds[0]]),409);
  await expect(await current(0),204);
  await expect(await chunk(rel,0,0),403);
  await expect(await upload(rel,0,randomBytes(CHUNK)),400);
  await expect(await send(aa,ar+'/'+rel.id+'/chunks/0','PUT',Buffer.from('denied'),cashier),401);
  await expect(await upload(rel,0),200);await expect(await upload(rel,0),200);
  await expect(await action(rel,'finalize'),409);
  await expect(await upload(rel,1),200);
  const k1='ezhub-release-v1/'+rel.id+'/1-'+rel.manifest.chunkSha256[1];
  await kv.delete(k1);
  await expect(await action(rel,'finalize'),503);
  await expect(await upload(rel,1),200);
  const ready=await expect(await action(rel,'finalize'),200);assert.equal(ready.item.status,'ready');assert.deepEqual(ready.item.uploadedChunks,[0,1]);
  await expect(await upload(rel,0,Buffer.from('not a draft')),409);
  await expect(await action(rel,'targets',[pcIds[2]]),409);
  await expect(await action(rel,'targets',[pcIds[3]]),409);
  await expect(await action(rel,'targets',[pcIds[0],pcIds[2]]),409);
  assert.equal((await db.prepare('SELECT count(*) n FROM update_targets').first()).n,0);
  const stage=await expect(await action(rel,'targets',[pcIds[0]]),200);assert.equal(stage.item.targets[0].state,'queued');
  const offered=await expect(await current(0),200);assert.equal(offered.releaseId,rel.id);assert.equal(offered.signedManifest,rel.envelope.signedManifest);assert.equal(offered.manifestSignature,rel.envelope.manifestSignature);assert.equal(offered.applyAuthorized,false);
  await expect(await current(1),204);await expect(await current(0,'1.0.43'),204);await expect(await current(0,'1.0.42-beta'),400);
  await expect(await send(da,dr+'/'+rel.id+'/chunks/0','GET'),401);
  await expect(await chunk(rel,1,0),403);await expect(await chunk(rel,0,2),404);
  const result=await chunk(rel,0,0);assert.equal(result.status,200);assert.equal(sha(Buffer.from(await result.arrayBuffer())),rel.manifest.chunkSha256[0]);
  await expect(await action(rel,'apply',[pcIds[0]]),409);
  await expect(await stat(rel,0,'verified',{installedAgentVersion:'1.0.43',installedShellVersion:'1.0.43'}),409);
  await expect(await stat(rel,0,'downloading'),204);await expect(await stat(rel,0,'staged'),204);
  const deniedApply=await expect(await send(stageAdmin,ar+'/'+rel.id+'/apply','POST',{pcIds:[pcIds[0]]},admin),409);
  assert.match(deniedApply.error.message,/rollback verification pending/);

  await expect(await action(rel,'apply',[pcIds[0]]),200);
  const disabledCurrent=dr+'/current?current=1.0.42';
  assert.equal((await expect(await send(stageDevice,disabledCurrent,'GET',undefined,signed(d[0],disabledCurrent,'GET')),200)).applyAuthorized,false);
  const applyingPath=dr+'/'+rel.id+'/status',applyingBody={state:'applying'};
  await expect(await send(stageDevice,applyingPath,'POST',applyingBody,signed(d[0],applyingPath,'POST',applyingBody)),409);

  const loginBody={kind:'password',username:'ez1',password:'Fixture-Player',pcId:pcIds[0],hwid:'hw-0'};
  const player=await expect(await agentCall(0,'/api/v1/auth/login','POST',loginBody),200);
  assert.equal((await expect(await current(0),200)).applyAuthorized,false);
  await expect(await stat(rel,0,'applying'),409);
  const logoutBody={reason:'user'},logout='/api/v1/auth/logout';
  await expect(await send(da,logout,'POST',logoutBody,{...signed(d[0],logout,'POST',logoutBody),'X-User-Token':player.accessToken}),204);
  assert.equal((await expect(await current(0),200)).applyAuthorized,true);
  await expect(await stat(rel,0,'applying'),204);
  await expect(await action(rel,'cancel',[pcIds[0]]),409);
  await expect(await send(aa,ar+'/'+rel.id,'DELETE',undefined,admin),409);
  await expect(await stat(rel,0,'verified',{installedAgentVersion:'1.0.43',installedShellVersion:'1.0.42'}),400);
  await expect(await stat(rel,0,'verified',{installedAgentVersion:'1.0.43',installedShellVersion:'1.0.43'}),204);
  await expect(await stat(rel,0,'verified',{installedAgentVersion:'1.0.43',installedShellVersion:'1.0.43'}),204);
  await expect(await current(0),204);
  await expect(await action(rel,'targets',[pcIds[1]]),200);
  await expect(await stat(rel,1,'downloading'),204);
  await expect(await action(rel,'cancel',[pcIds[1]]),200);
  await expect(await chunk(rel,1,0),403);
  await expect(await current(1),204);
  const retired=await expect(await send(aa,ar+'/'+rel.id,'DELETE',undefined,admin),200);assert.equal(retired.item.status,'retired');
  assert.equal(await kv.get(k1,'arrayBuffer'),null);
  const rel2=makeRelease('1.0.44',Buffer.from('release two')),rel3=makeRelease('1.0.45',Buffer.from('release three')),rel4=makeRelease('1.0.46',Buffer.from('release four'));
  await expect(await create(rel2),200);await expect(await create(rel3),200);await expect(await create(rel4),409);
  await expect(await send(aa,ar+'/'+rel2.id,'DELETE',undefined,admin),200);
  await expect(await create(rel4),200);
  await expect(await create(makeRelease('1.0.45',Buffer.from('different same version'))),409);
  await expect(await send(aa,ar+'/'+rel3.id,'DELETE',undefined,admin),200);
  await expect(await create(makeRelease('1.0.42',Buffer.from('older'))),400);
  // The new publisher cannot sign the transition itself, or target clients without both transitioned components.
  await expect(await send(aa,ar+'/'+rel4.id,'DELETE',undefined,admin),200);
  await expect(await create(makeRelease('1.0.49',Buffer.from('bad transition'),{},secondarySigner)),400);
  const next=makeRelease('1.0.50',Buffer.from('second publisher'),{},secondarySigner);
  await expect(await create(next),200);
  await expect(await upload(next,0),200);
  await expect(await action(next,'finalize'),200);
  await expect(await action(next,'targets',[pcIds[0]]),409);
  await db.prepare('UPDATE devices SET agent_version=?,shell_version=? WHERE id=?').bind('1.0.49','1.0.49',pcIds[0]).run();
  await db.prepare('UPDATE devices SET agent_version=?,shell_version=? WHERE id=?').bind('1.0.49','1.0.48',pcIds[1]).run();
  await expect(await action(next,'targets',[pcIds[1]]),409);
  await expect(await action(next,'targets',[pcIds[0]]),200);
  assert.equal((await expect(await current(0,'1.0.49'),200)).releaseId,next.id);
  await expect(await current(1,'1.0.49'),204);
  await expect(await chunk(next,1,0),403);
  assert.equal((await chunk(next,0,0)).status,200);
  // With the two publisher paths enabled, retain each latest ready package and permit one temporary upload.
  const primary51=makeRelease('1.0.51',Buffer.from('primary latest'));
  await expect(await create(primary51),200); await expect(await upload(primary51,0),200); await expect(await action(primary51,'finalize'),200);
  const primary52=makeRelease('1.0.52',Buffer.from('primary replacement'));
  await expect(await create(primary52),200); await expect(await upload(primary52,0),200); await expect(await action(primary52,'finalize'),200);
  const primary53=makeRelease('1.0.53',Buffer.from('new upload after retirement'));
  await expect(await create(primary53),200);
  assert.equal((await db.prepare('SELECT status FROM update_releases WHERE id=?').bind(primary51.id).first()).status,'retired');
  assert.equal(await kv.get('ezhub-release-v1/'+primary51.id+'/0-'+primary51.manifest.chunkSha256[0],'arrayBuffer'),null);
  assert.equal((await db.prepare('SELECT status FROM update_releases WHERE id=?').bind(primary52.id).first()).status,'ready');
  assert.equal((await db.prepare('SELECT status FROM update_releases WHERE id=?').bind(next.id).first()).status,'ready');
  assert.equal((await db.prepare('SELECT state FROM update_targets WHERE release_id=? AND pc_id=?').bind(next.id,pcIds[0]).first()).state,'queued');
  assert.ok(await kv.get('ezhub-release-v1/'+next.id+'/0-'+next.manifest.chunkSha256[0],'arrayBuffer'));
  // Active older same-publisher target protects its bytes; an exact fresh heartbeat reconciles a manual install.
  await expect(await action(primary52,'targets',[pcIds[1]]),200);
  await expect(await stat(primary52,1,'downloading'),204); await expect(await stat(primary52,1,'staged'),204);
  await expect(await upload(primary53,0),200); await expect(await action(primary53,'finalize'),200);
  const primary54=makeRelease('1.0.54',Buffer.from('new release after manual install'));
  await expect(await create(primary54),409);
  assert.ok(await kv.get('ezhub-release-v1/'+primary52.id+'/0-'+primary52.manifest.chunkSha256[0],'arrayBuffer'));
  await db.prepare('UPDATE devices SET agent_version=?,shell_version=?,last_seen_at=? WHERE id=?').bind('1.0.52','1.0.52',new Date(Date.now()+1000).toISOString(),pcIds[1]).run();
  await expect(await create(primary54),200);
  assert.equal((await db.prepare('SELECT state FROM update_targets WHERE release_id=? AND pc_id=?').bind(primary52.id,pcIds[1]).first()).state,'verified');
  assert.equal((await db.prepare('SELECT status FROM update_releases WHERE id=?').bind(primary52.id).first()).status,'retired');
  assert.equal(await kv.get('ezhub-release-v1/'+primary52.id+'/0-'+primary52.manifest.chunkSha256[0],'arrayBuffer'),null);
  // Interrupted explicit deletion is retried without losing history, even when a subsequent create hits quota.
  await db.prepare("UPDATE update_releases SET status='deleting' WHERE id=?").bind(primary53.id).run();
  await expect(await create(makeRelease('1.0.55',Buffer.from('quota retry'))),409);
  assert.equal((await db.prepare('SELECT status FROM update_releases WHERE id=?').bind(primary53.id).first()).status,'retired');
  assert.equal(await kv.get('ezhub-release-v1/'+primary53.id+'/0-'+primary53.manifest.chunkSha256[0],'arrayBuffer'),null);
  assert.equal((await db.prepare('SELECT count(*) n FROM update_release_guard').first()).n,0);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
 }finally{await mf.dispose();}
});
