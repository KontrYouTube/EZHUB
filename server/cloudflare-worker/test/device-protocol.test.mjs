import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {generateKeyPairSync,randomUUID,randomBytes,createHash,createHmac,pbkdf2Sync} from 'node:crypto';
import {readdirSync,readFileSync} from 'node:fs';
import {sanitizeNetwork,statusOf,commandPayload,etagMatches,sanitizeClubInventory,sanitizeAcSleepPolicy} from '../src/device-wire.ts';

test('network metadata is validated, never used as identity, and LAN is independent of Tailscale',()=>{
 const network=sanitizeNetwork({lanIpv4:'192.168.10.24',tailscaleIpv4:'100.91.1.5',adapters:[
  {name:'Ethernet',type:'ethernet',status:'up',ipv4Addresses:['192.168.10.24','10.1.1.999']},
  {name:'Tailscale',type:'tailscale',status:'up',ipv4Addresses:['100.91.1.5']},
  {name:'Hyper-V',type:'other',status:'up',ipv4Addresses:['172.28.16.1']}]});
 assert.equal(network.lanIpv4,'192.168.10.24');assert.equal(network.tailscaleIpv4,'100.91.1.5');
 assert.deepEqual(network.adapters[0].ipv4Addresses,['192.168.10.24']);
 assert.equal(sanitizeNetwork({...network,lanIpv4:'172.28.16.1'}).lanIpv4,null);
 assert.equal(sanitizeNetwork({...network,tailscaleIpv4:'8.8.8.8'}).tailscaleIpv4,null);
 assert.equal(statusOf('busy',false,true,false),'free');
 assert.equal(statusOf('free',true,true,false),'busy');
 assert.equal(statusOf('free',true,false,false),'maintenance');
});
test('fixed command whitelist cannot execute arbitrary code; power is not forced',()=>{
 assert.throws(()=>commandPayload('launchGame','cmd.exe'),/Unsupported/);
 assert.throws(()=>commandPayload('resetProfile'),/Unsupported/);
 assert.throws(()=>commandPayload('message',''),/required/);
 assert.equal(commandPayload('reboot','confirmed').force,false);
 assert.equal(commandPayload('shutdown').delaySec,5);
 assert.equal(commandPayload('message','hi','info','uuid').requiresAck,true);
 assert.equal(etagMatches('W/"c4", "other"','"c4"'),true);
});
const hash=x=>createHash('sha256').update(x).digest('hex');
const password='SyntheticOnlyPassword-42';
function hashPassword(){
 const salt=randomBytes(16);
 return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(password,salt,210000,32,'sha256').toString('base64');
}
function signed(device,method,path,body,extra={}){
 const timestamp=Math.floor(Date.now()/1000).toString();
 return {Authorization:'Bearer '+device.accessToken,'X-Timestamp':timestamp,
  'X-Signature':createHmac('sha256',Buffer.from(device.signingSecret,'base64')).update(timestamp+method+path+hash(body??'')).digest('hex'),...extra};
}
test('actual SQLite DO hibernatable socket, signed heartbeat, ETag, acknowledgement and reconnect isolation',{timeout:120000},async()=>{
 const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
 const clubId=randomUUID(),key='synthetic-enroll-'+randomUUID();
 const shared={MODE:'local',DEVICE_HOST:'device.example.invalid',ADMIN_HOST:'admin.example.invalid',ADMIN_ORIGIN:'http://127.0.0.1:8788',
  CLUB_ID:clubId,CLUB_KEY_HASH:hash(key),JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey};
 const common={script:compiled.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:randomUUID()}};
 const m=new Miniflare(convertV4MiniflareOptions({workers:[
  {...common,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{
   HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
  {...common,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{
   HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}}
 ]}));
 let socket,second;
 try{
  const db=await m.getD1Database('DB','device');
  for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()){
   const sql=readFileSync('migrations/'+file,'utf8');
   for(const piece of sql.split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(piece).run();
  }
  const adminId=randomUUID(),playerId=randomUUID(),ph=hashPassword();
  await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(adminId,'admin','admin',ph,'admin').run();
  await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(playerId,'ez1','member',ph,'ez1').run();
  const da=await m.getWorker('device'),aa=await m.getWorker('admin');
  const send=async(worker,path,method='GET',data,headers={})=>{
   const url=(worker===aa?'http://127.0.0.1:8788':'http://127.0.0.1:8787')+path;
   const body=data===undefined?undefined:typeof data==='string'?data:JSON.stringify(data);
   return worker.fetch(url,{method,headers:{...(body!==undefined?{'content-type':'application/json'}:{}),...headers},...(body===undefined?{}:{body})});
  };
  const expect=async(response,status)=>{const body=await response.text();assert.equal(response.status,status,body.slice(0,400));return body?JSON.parse(body):null;};
  const admin=await expect(await send(aa,'/api/v1/admin/private-login','POST',{username:'admin',password}),200);
  const adminHeaders={Authorization:'Bearer '+admin.token};
  const hwid='synthetic-device-hwid',reg={hwid,machineName:'TEST-PC',agentVersion:'1.0.35',ipAddress:'192.0.2.10',macAddress:'00:00:00:00:00:01',hardware:{}};
  await expect(await send(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':key}),403);
  await db.prepare('UPDATE devices SET approved=1 WHERE hwid=?').bind(hwid).run();
  const device=await expect(await send(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':key}),200);
  const homes=await expect(await send(aa,'/api/v1/admin/private-apps','GET',undefined,adminHeaders),200);
  const epic=homes.items.find(x=>x.title==='Epic Games Launcher');
  assert.equal(epic.enabled,false);
  const selected=await expect(await send(aa,'/api/v1/admin/private-apps','PUT',{id:epic.id,enabled:true,version:homes.version},adminHeaders),200);
  assert.equal(selected.items.find(x=>x.id===epic.id).enabled,true);
  const oversizedPath='/api/v1/agents/'+device.pcId+'/heartbeat';
  const oversized='x'.repeat(4*1024*1024+1);
  await expect(await send(da,oversizedPath,'POST',oversized,signed(device,'POST',oversizedPath,oversized)),413);
  const appPath='/api/v1/apps';
  const published=await expect(await send(da,appPath,'GET',undefined,signed(device,'GET',appPath)),200);
  assert.equal(published.items.find(x=>x.id===epic.id).allowed,true);
  assert.ok(published.items.every(x=>x.exePath===''));
  const prefix='/api/v1/agents/'+device.pcId;
  const loginPath='/api/v1/auth/login',loginBody=JSON.stringify({kind:'password',username:'ez1',password,pcId:device.pcId,hwid});
  const login=await expect(await send(da,loginPath,'POST',loginBody,signed(device,'POST',loginPath,loginBody)),200);
  const beatPath=prefix+'/heartbeat',beatBody=JSON.stringify({status:'busy',currentSessionId:login.session.id,agentVersion:'1.0.35',shellVersion:'1.0.35',
   uptimeSec:100,ipAddress:'192.0.2.10',policyVersion:0,runningGames:[],offlineQueue:0,shellConnected:true,
   network:{lanIpv4:'192.0.2.10',tailscaleIpv4:'100.91.1.5',adapters:[
    {name:'Ethernet',type:'ethernet',status:'up',ipv4Addresses:['192.0.2.10']},
    {name:'Tailscale',type:'tailscale',status:'up',ipv4Addresses:['100.91.1.5']}]}});
  const heartbeat=await expect(await send(da,beatPath,'POST',beatBody,signed(device,'POST',beatPath,beatBody)),200);
  assert.equal(heartbeat.pcStatus,'busy');assert.equal(heartbeat.playerToken.userId,playerId);
  // Real authenticated route: telemetry arrives through the signed PC heartbeat, report through admin bearer.
  const usageBody=JSON.stringify({...JSON.parse(beatBody),runningApps:[{appId:epic.id,title:'Wrong title',startedAt:new Date().toISOString()}]});
  await expect(await send(da,beatPath,'POST',usageBody,signed(device,'POST',beatPath,usageBody)),200);
  await expect(await send(aa,'/api/v1/admin/home-usage?days=7'),401);
  const usage=await expect(await send(aa,'/api/v1/admin/home-usage?days=7','GET',undefined,adminHeaders),200);
  assert.deepEqual(usage.items,[{kind:'app',id:epic.id,title:'Epic Games Launcher',launches:1,durationMs:0}]);
  await expect(await send(aa,'/api/v1/admin/home-usage?days=8','GET',undefined,adminHeaders),400);
  const stored=await db.prepare('SELECT network FROM devices WHERE id=?').bind(device.pcId).first();
  assert.equal(JSON.parse(stored.network).tailscaleIpv4,'100.91.1.5');
  const telemPath=prefix+'/telemetry',callAt=new Date().toISOString();
  const telemBody=JSON.stringify({samples:[{at:callAt,cpuPct:12,gpuPct:20,ramUsedMb:1000,temps:{cpu:40},netMbps:{up:0.2,down:1}}],
   events:[{kind:'callAdmin',at:callAt,data:{pcId:device.pcId,at:callAt,category:'help',message:'Synthetic support'}}],
   hardware:{cpu:{name:'Synthetic CPU'}},logsTail:['LOCAL-ONLY-TEST-LOG']});
  await expect(await send(da,telemPath,'POST',telemBody,signed(device,'POST',telemPath,telemBody)),204);
  await expect(await send(da,telemPath,'POST',telemBody,signed(device,'POST',telemPath,telemBody)),204);
  const metrics=await db.prepare('SELECT last_metrics_json FROM device_state WHERE pc_id=?').bind(device.pcId).first();
  assert.equal(JSON.parse(metrics.last_metrics_json).cpuPct,12);
  assert.ok(!metrics.last_metrics_json.includes('LOCAL-ONLY-TEST-LOG'));
  const tickets=await db.prepare('SELECT count(*) AS n FROM admin_calls WHERE pc_id=?').bind(device.pcId).first();
  assert.equal(tickets.n,1);
  const wrong='/api/v1/agents/'+randomUUID()+'/heartbeat';
  await expect(await send(da,wrong,'POST',beatBody,signed(device,'POST',wrong,beatBody)),403);
  const configPath=prefix+'/config';
  const configRes=await send(da,configPath,'GET',undefined,signed(device,'GET',configPath));
  const etag=configRes.headers.get('ETag');assert.ok(etag);
  assert.equal((await expect(configRes,200)).session.privateClub,true);
  assert.equal((await send(da,configPath,'GET',undefined,signed(device,'GET',configPath,undefined,{'If-None-Match':etag}))).status,304);
  await expect(await send(da,'/ws/agent','GET',undefined,{Upgrade:'websocket','Sec-WebSocket-Protocol':'wrong',Authorization:'Bearer '+device.accessToken}),426);
  const wsHeaders={Upgrade:'websocket','Sec-WebSocket-Protocol':'clubshell.v1'};
  const legacy=()=>send(da,'/ws/agent','GET',undefined,{...wsHeaders,Authorization:'Bearer '+device.accessToken});
  // No credential in a query URL, even if the Authorization header matches it.
  await expect(await send(da,'/ws/agent?token='+device.accessToken,'GET',undefined,wsHeaders),401);
  await expect(await send(da,'/ws/agent?token='+device.accessToken,'GET',undefined,{...wsHeaders,Authorization:'Bearer '+device.accessToken}),401);
  const newPath=()=>'/ws/agent?nonce='+randomBytes(16).toString('hex');
  const signedOpen=(path,headers)=>send(da,path,'GET',undefined,{...wsHeaders,...headers});
  const missingNonce=signed(device,'GET','/ws/agent',undefined);
  await expect(await signedOpen('/ws/agent',missingNonce),401);
  const badPath=newPath();
  await expect(await signedOpen(badPath,{Authorization:'Bearer '+device.accessToken}),401);
  await expect(await signedOpen(badPath,signed(device,'GET',badPath,undefined,{'X-Signature':'0'.repeat(64)})),401);
  const stalePath=newPath(),staleTime=(Math.floor(Date.now()/1000)-301).toString();
  await expect(await signedOpen(stalePath,signed(device,'GET',stalePath,undefined,{'X-Timestamp':staleTime,
    'X-Signature':createHmac('sha256',Buffer.from(device.signingSecret,'base64')).update(staleTime+'GET'+stalePath+hash('')).digest('hex')})),401);
  // Failed proof must not opt an existing 1.0.x device into the new protocol.
  assert.equal((await db.prepare('SELECT ws_proof_required FROM devices WHERE id=?').bind(device.pcId).first()).ws_proof_required,0);
  const wsRes=await legacy();assert.equal(wsRes.status,101,await (wsRes.status===101?Promise.resolve(''):wsRes.text()));
  socket=wsRes.webSocket;assert.ok(socket);socket.accept();
  const first=await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first();
  assert.ok(first.connection_epoch);
  socket.addEventListener('message',event=>{
   const frame=JSON.parse(event.data);
   if(frame.type==='command'){
    assert.equal(frame.name,'message');
    assert.equal(frame.payload.text,'synthetic message');
    socket.send(JSON.stringify({type:'ack',id:randomUUID(),ts:new Date().toISOString(),payload:null,ack:{id:frame.id,ok:true,result:{deliveredAt:new Date().toISOString()}}}));
   }
  });
  const commandPath='/api/v1/admin/pcs/'+device.pcId+'/command';
  const cmd=await expect(await send(aa,commandPath,'POST',{kind:'message',text:'synthetic message'},adminHeaders),200);
  assert.equal(cmd.ack.ok,true);
  assert.ok(cmd.ack.result.deliveredAt);
  await expect(await send(aa,commandPath,'POST',{kind:'launchGame',text:'cmd.exe'},adminHeaders),400);
  const hub=await m.getDurableObjectNamespace('HUB','device');
  const credential=await db.prepare('SELECT credentials_version FROM devices WHERE id=?').bind(device.pcId).first();
  // A failed signed DO upgrade (credential rotated between Worker and DO) must not
  // mark the device or replace the legacy epoch. The opt-in and epoch are atomic.
  const interrupted=await hub.get(hub.idFromName(device.pcId)).fetch('https://hub.internal/connect',{headers:{
    ...wsHeaders,'X-Club-Pc':device.pcId,'X-Club-Credentials-Version':String(credential.credentials_version+1),
    'X-Club-Expires':new Date(Date.now()+60_000).toISOString(),'X-Club-Signed-Proof':'1'}});
  assert.equal(interrupted.status,401);
  assert.equal((await db.prepare('SELECT ws_proof_required FROM devices WHERE id=?').bind(device.pcId).first()).ws_proof_required,0);
  assert.equal((await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first()).connection_epoch,first.connection_epoch);
  const provenPath=newPath(),proof=signed(device,'GET',provenPath,undefined);
  const newer=await signedOpen(provenPath,proof);assert.equal(newer.status,101);second=newer.webSocket;second.accept();
  assert.equal((await db.prepare('SELECT ws_proof_required FROM devices WHERE id=?').bind(device.pcId).first()).ws_proof_required,1);
  const provenEpoch=await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first();
  await expect(await legacy(),401);
  // Model a legacy request authenticated by the Worker just before successful signed activation.
  // The internal DO must also reject the stale authorization and preserve the active connection.
  const raced=await hub.get(hub.idFromName(device.pcId)).fetch('https://hub.internal/connect',{headers:{
    ...wsHeaders,'X-Club-Pc':device.pcId,'X-Club-Credentials-Version':String(credential.credentials_version),
    'X-Club-Expires':new Date(Date.now()+60_000).toISOString(),'X-Club-Signed-Proof':'0'}});
  assert.equal(raced.status,401);
  await expect(await signedOpen(provenPath,proof),401); // single-use proof cannot displace the active socket
  await expect(await signedOpen(newPath(),proof),401); // target/nonce is cryptographically bound
  const rejected=await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first();
  assert.equal(provenEpoch.connection_epoch,rejected.connection_epoch);
  // Reconnect within the same second uses another nonce and is accepted.
  const reconnectPath=newPath(),reconnect=await signedOpen(reconnectPath,signed(device,'GET',reconnectPath,undefined));
  assert.equal(reconnect.status,101);second=reconnect.webSocket;second.accept();
  const live=await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first();
  assert.notEqual(first.connection_epoch,live.connection_epoch);
  const restAck=new Promise((resolve,reject)=>{
   second.addEventListener('message',event=>{void (async()=>{
    const frame=JSON.parse(event.data);
    if(frame.type!=='command')return;
    assert.equal(frame.name,'lock');
    const pendingPath=prefix+'/commands';
    const pending=await expect(await send(da,pendingPath,'GET',undefined,signed(device,'GET',pendingPath)),200);
    assert.ok(pending.items.some(i=>i.id===frame.id&&i.name==='lock'));
    const ackPath=pendingPath+'/'+frame.id+'/ack',ackBody=JSON.stringify({ok:true});
    await expect(await send(da,ackPath,'POST',ackBody,signed(device,'POST',ackPath,ackBody)),204);
    resolve();
   })().catch(reject)});
  });
  const lock=await expect(await send(aa,commandPath,'POST',{kind:'lock'},adminHeaders),200);
  await restAck;
  assert.equal(lock.ack.ok,true);
  second.close(1000,'test');
  for(let x=0;x<20;x++){
   const state=await db.prepare('SELECT connection_epoch FROM device_state WHERE pc_id=?').bind(device.pcId).first();
   if(!state?.connection_epoch)break;
   await new Promise(r=>setTimeout(r,50));
  }
  await expect(await send(aa,commandPath,'POST',{kind:'message',text:'offline'},adminHeaders),409);
 } finally {try{socket?.close()}catch{}try{second?.close()}catch{}await m.dispose();}
});

test('inventory is bounded and excludes paths, arguments and unknown install states',()=>{
 const id=randomUUID(),bad=randomUUID();
 const value=sanitizeClubInventory([{id,title:'Counter-Strike',kind:'game',installed:true,exePath:'C:\\private\\secret.exe',args:'x'},
 {id:bad,title:'C:\\private',kind:'game',installed:true},{id:randomUUID(),title:'Invalid',kind:'app',installed:'yes'}]);
 assert.deepEqual(value,[{id,title:'Counter-Strike',kind:'game',installed:true}]);
 assert.equal(sanitizeClubInventory(undefined),null);
 assert.equal(sanitizeAcSleepPolicy('applied'),'applied');assert.equal(sanitizeAcSleepPolicy('arbitrary'),null);
});
