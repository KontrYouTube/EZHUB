import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPairSync, randomUUID, randomBytes, createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const password='SyntheticDownloadTestPassword!42';
const passwordHash=()=>{
  const salt=randomBytes(16);
  return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(password,salt,210000,32,'sha256').toString('base64');
};
function signedHeaders(device,method,path,body,extra={}){
  const time=Math.floor(Date.now()/1000).toString();
  return {Authorization:'Bearer '+device.accessToken,'X-Timestamp':time,
    'X-Signature':createHmac('sha256',Buffer.from(device.signingSecret,'base64')).update(time+method+path+hash(body??'')).digest('hex'),...extra};
}

test('actual local Cloudflare Worker signed device approval, dashboard decision and socket replacement', {timeout:120000}, async()=>{
  const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
  const script=compiled.outputFiles[0].text;
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const clubId=randomUUID(),enrollment='synthetic-download-'+randomUUID(),dbId=randomUUID();
  const bindings={MODE:'local',DEVICE_HOST:'device.example.invalid',ADMIN_HOST:'admin.example.invalid',ADMIN_ORIGIN:'http://127.0.0.1:8788',
    CLUB_ID:clubId,CLUB_KEY_HASH:hash(enrollment),JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey};
  const common={script,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:dbId}};
  const m=new Miniflare(convertV4MiniflareOptions({workers:[
    {...common,name:'device',bindings:{...bindings,SURFACE:'device'},durableObjects:{
      HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
    {...common,name:'admin',bindings:{...bindings,SURFACE:'admin'},durableObjects:{
      HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}}
  ]}));
  const sockets=[];
  try{
    const db=await m.getD1Database('DB','device');
    for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()){
      const sql=readFileSync('migrations/'+file,'utf8');
      for(const part of sql.split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(part).run();
    }
    const da=await m.getWorker('device'),aa=await m.getWorker('admin');
    const dispatch=(worker,path,method='GET',body,headers={})=>{
      const base=worker===aa?'http://127.0.0.1:8788':'http://127.0.0.1:8787';
      return worker.fetch(base+path,{method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...headers},
        ...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})});
    };
    const expect=async(res,status,label)=>{
      const text=await res.text();assert.equal(res.status,status,label+': '+(res.status===status?'':text.slice(0,800)));
      return text?JSON.parse(text):null;
    };
    const ph=passwordHash();
    for(const username of ['admin','ez1'])await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)')
      .bind(randomUUID(),username,username==='admin'?'admin':'member',ph,username).run();
    const a=await expect(await dispatch(aa,'/api/v1/admin/private-login','POST',{username:'admin',password}),200,'admin login');
    const adm={Authorization:'Bearer '+a.token};
    const reg={hwid:'synthetic-ez1',machineName:'EZ-HUB-1',agentVersion:'1.0.35',ipAddress:'192.0.2.11',macAddress:'00:00:00:00:00:01',hardware:{}};
    await expect(await dispatch(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':enrollment}),403,'pending enroll');
    const pending=await db.prepare('SELECT id FROM devices WHERE hwid=?').bind(reg.hwid).first();
    await expect(await dispatch(aa,'/api/v1/admin/pcs/'+pending.id,'PATCH',{number:2,name:'EZ2',maintenance:false},adm),200,'assign EZ2 for ez1 account');
    const d=await expect(await dispatch(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':enrollment}),200,'enroll');
    const loginPath='/api/v1/auth/login', loginBody=JSON.stringify({kind:'password',username:'ez1',password,pcId:d.pcId,hwid:reg.hwid});
    const player=await expect(await dispatch(da,loginPath,'POST',loginBody,signedHeaders(d,'POST',loginPath,loginBody)),200,'player login');
    const signed=(path,method='GET',body)=>{
      const b=body===undefined?undefined:JSON.stringify(body);
      return dispatch(da,path,method,b,signedHeaders(d,method,path,b,{'X-User-Token':player.accessToken}));
    };
    const route='/api/v1/downloads/requests', adminRoute='/api/v1/admin/download-requests', fp='a'.repeat(64);
    const body=id=>({requestId:id,sessionId:player.session.id,fingerprint:fp,fileName:'safe.txt',domain:'example.org',
      sizeBytes:null,lanIpv4:'192.168.10.23',tailscaleIpv4:'100.97.172.78'});
    const first=randomUUID();
    await expect(await signed(route,'POST',body(first)),409,'no socket no approval');
    const connect=async()=>{
      const response=await dispatch(da,'/ws/agent','GET',undefined,{Upgrade:'websocket','Sec-WebSocket-Protocol':'clubshell.v1',Authorization:'Bearer '+d.accessToken});
      assert.equal(response.status,101,'WS upgrade');
      const ws=response.webSocket; assert.ok(ws); ws.accept(); sockets.push(ws); return ws;
    };
    await connect();
    const heartbeat='/api/v1/agents/'+d.pcId+'/heartbeat';
    await expect(await signed(heartbeat,'POST',{agentVersion:'1.0.35',shellVersion:'1.0.35',ipAddress:'192.168.10.23',status:'busy',runningGames:[],shellConnected:true}),200,'live heartbeat');
    const created=await expect(await signed(route,'POST',body(first)),201,'created');
    assert.equal(created.status,'pending'); assert.equal(created.fileName,'safe.txt'); assert.equal(created.pcNumber,2);
    assert.equal('fingerprint' in created,false);
    await expect(await signed(route+'/'+first+'/consume','POST',{fingerprint:fp}),409,'not yet approved');
    await expect(await signed(route+'/'+first+'/local-approve','POST',{username:'ez1',password}),403,'member not admin');
    await expect(await signed(route+'/'+first+'/local-approve','POST',{username:'admin',password:'incorrect'}),401,'bad password');
    const local=await expect(await signed(route+'/'+first+'/local-approve','POST',{username:'admin',password}),200,'local admin approves');
    assert.equal(local.status,'approved');
    await expect(await signed(route+'/'+first+'/consume','POST',{fingerprint:'b'.repeat(64)}),409,'wrong exact fingerprint');
    const claims=await Promise.all([signed(route+'/'+first+'/consume','POST',{fingerprint:fp}),signed(route+'/'+first+'/consume','POST',{fingerprint:fp})]);
    assert.deepEqual(claims.map(r=>r.status).sort(),[200,409]);
    const result=await expect(await signed(route+'/'+first+'/result','POST',{status:'completed',bytes:42}),200,'real result report');
    assert.equal(result.status,'consumed'); assert.equal(result.resultStatus,'completed'); assert.equal(result.resultBytes,42);
    await expect(await signed(route+'/'+first+'/result','POST',{status:'failed',bytes:0}),409,'result write-once');

    const second=randomUUID();
    await expect(await signed(route,'POST',body(second)),201,'new pending');
    await expect(await dispatch(aa,adminRoute+'/'+second+'/approve','POST',{},adm),200,'remote approve');
    await connect(); // Same device, new WebSocket generation. Old approval must not authorize.
    await expect(await signed(route+'/'+second+'/consume','POST',{fingerprint:fp}),409,'replacement socket denies stale');
    const stale=await expect(await signed(route+'/'+second,'GET'),200,'query stale'); assert.equal(stale.status,'cancelled');
    const third=randomUUID();
    await expect(await signed(route,'POST',body(third)),201,'third pending');
    await expect(await dispatch(aa,adminRoute+'/'+third+'/deny','POST',{},adm),200,'remote deny');
    await expect(await signed(route+'/'+third+'/consume','POST',{fingerprint:fp}),409,'denied cannot consume');
    const logs=await expect(await dispatch(aa,adminRoute,'GET',undefined,adm),200,'admin metadata list');
    assert.equal(logs.items.length,3);
    for(const r of logs.items)for(const key of ['url','fingerprint','loginTokenHash','connectionEpoch','password'])assert.equal(key in r,false);
    const counts=await db.prepare("SELECT action,count(*) AS n FROM download_request_events GROUP BY action").all();
    assert.equal(counts.results.find(r=>r.action==='consumed').n,1);
    assert.equal(counts.results.find(r=>r.action==='downloadCompleted').n,1);
  }finally{
    for(const ws of sockets){try{ws.close(1000,'test complete');}catch{}}
    await m.dispose();
  }
});
