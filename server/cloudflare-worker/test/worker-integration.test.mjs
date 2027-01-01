import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPairSync, randomUUID, randomBytes, createHash, createHmac, pbkdf2Sync } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const pw='SyntheticOnlyPassword-42';
const passwordHash=password=>{
  const salt=randomBytes(16);
  return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(password,salt,210000,32,'sha256').toString('base64');
};
function signedHeaders(device,method,path,body,extra={}) {
  const time=Math.floor(Date.now()/1000).toString();
  const sig=createHmac('sha256',Buffer.from(device.signingSecret,'base64')).update(time+method+path+hash(body??'')).digest('hex');
  return {'Authorization':'Bearer '+device.accessToken,'X-Timestamp':time,'X-Signature':sig,...extra};
}

test('real local Worker/D1 service surfaces, six accounts, signed device protocol and admin session coexist', {timeout:120000}, async () => {
  const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
  const script=compiled.outputFiles[0].text;
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
  const clubId=randomUUID(), enrollment='synthetic-enrollment-'+randomUUID();
  const bindings={MODE:'local',DEVICE_HOST:'device.example.invalid',ADMIN_HOST:'admin.example.invalid',ADMIN_ORIGIN:'http://127.0.0.1:8788',
    CLUB_ID:clubId,CLUB_KEY_HASH:hash(enrollment),JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey};
  const dbId=randomUUID();
  const common={script,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:dbId}};
  const m=new Miniflare(convertV4MiniflareOptions({workers:[
    {...common,name:'device',bindings:{...bindings,SURFACE:'device'},durableObjects:{
      HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
    {...common,name:'admin',bindings:{...bindings,SURFACE:'admin'},durableObjects:{
      HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}}
  ]}));
  try {
    const db=await m.getD1Database('DB','device');
    for(const file of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()){
      const sql=readFileSync('migrations/'+file,'utf8');
      for(const part of sql.split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean)) await db.prepare(part).run();
    }
    const da=await m.getWorker('device'), aa=await m.getWorker('admin');
    const dispatch=async(worker,path,method='GET',body,headers={})=>{
      const base=worker===aa?'http://127.0.0.1:8788':'http://127.0.0.1:8787';
      const init={method,headers:{...(body===undefined?{}:{'content-type':'application/json'}),...headers},...(body===undefined?{}:{body:typeof body==='string'?body:JSON.stringify(body)})};
      return worker.fetch(base+path,init);
    };
    const expect=async(r,status,label)=>{
      const text=await r.text();
      assert.equal(r.status,status,label+': '+(r.status===status?'':text.slice(0,800)));
      return text?JSON.parse(text):null;
    };
    const names=['admin','ez1','ez2','ez3','ez4','ez5'];
    let userHash=passwordHash(pw);
    for(const username of names) await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(randomUUID(),username,username==='admin'?'admin':'member',userHash,username).run();
    // Admin credentials alone do not suffice across the wrong host/route family.
    await expect(await dispatch(da,'/api/v1/admin/private-login','POST',{username:'admin',password:pw}),404,'device rejects admin');
    await expect(await dispatch(aa,'/api/v1/agents/register','POST',{}),404,'admin rejects devices');
    const a1=await expect(await dispatch(aa,'/api/v1/admin/private-login','POST',{username:'admin',password:pw}),200,'admin login');
    const a2=await expect(await dispatch(aa,'/api/v1/admin/private-login','POST',{username:'admin',password:pw}),200,'second admin login');
    assert.notEqual(a1.token,a2.token);
    const adm={Authorization:'Bearer '+a1.token};
    const accounts=await expect(await dispatch(aa,'/api/v1/admin/private-accounts','GET',undefined,adm),200,'six accounts');
    assert.deepEqual(accounts.items.map(x=>x.username).sort(),names.sort()); assert.ok(accounts.items.every(x=>x.exists&&x.passwordSet));
    const devices=[];
    // Enroll five synthetic PCs; the pending/approved state is seeded explicitly only in this isolated test.
    for(let number=1;number<=5;number++){
      const hwid='synthetic-hwid-'+number;
      const registration={hwid,machineName:'EZ-HUB-'+number,agentVersion:'1.0.35',ipAddress:'192.0.2.'+(10+number),macAddress:'00:00:00:00:00:0'+number,hardware:{}};
      await expect(await dispatch(da,'/api/v1/agents/register','POST',registration,{'X-Club-Key':enrollment}),403,'unknown device pending');
      await db.prepare('UPDATE devices SET approved=1 WHERE hwid=?').bind(hwid).run();
      const d=await expect(await dispatch(da,'/api/v1/agents/register','POST',registration,{'X-Club-Key':enrollment}),200,'approved enroll');
      assert.ok(d.pcId&&d.accessToken&&d.signingSecret);
      const loginPath='/api/v1/auth/login';
      const loginBody=JSON.stringify({kind:'password',username:'ez'+number,password:pw,pcId:d.pcId,hwid});
      const signed=signedHeaders(d,'POST',loginPath,loginBody);
      await expect(await dispatch(da,loginPath,'POST',loginBody,{...signed,'X-Signature':'0'.repeat(64)}),401,'reject tampered signature');
      const user=await expect(await dispatch(da,loginPath,'POST',loginBody,signed),200,'player ez'+number+' login');
      assert.equal(user.user.username,'ez'+number);
      devices.push({...d,hwid,userToken:user.accessToken});
    }
    const d=devices[4], verify='/api/v1/auth/admin-verify';
    const bad=JSON.stringify({username:'ez5',password:pw}), good=JSON.stringify({username:'admin',password:pw});
    await expect(await dispatch(da,verify,'POST',bad,signedHeaders(d,'POST',verify,bad)),403,'player denied admin');
    await expect(await dispatch(da,verify,'POST',good,signedHeaders(d,'POST',verify,good)),200,'admin local verify');
    for(const a of [a1,a2]) await expect(await dispatch(aa,'/api/v1/admin/me','GET',undefined,{Authorization:'Bearer '+a.token}),200,'web session remains active');
    // Logout only EZ5 and confirm EZ4 user can still be authorized independently.
    const logout='/api/v1/auth/logout', body=JSON.stringify({reason:'user'});
    await expect(await dispatch(da,logout,'POST',body,signedHeaders(d,'POST',logout,body,{'X-User-Token':d.userToken})),204,'EZ5 logout');
    const d4=devices[3];
    await expect(await dispatch(da,logout,'POST',body,signedHeaders(d4,'POST',logout,body,{'X-User-Token':d.userToken})),401,'foreign user token denied');
    await expect(await dispatch(da,logout,'POST',body,signedHeaders(d4,'POST',logout,body,{'X-User-Token':d4.userToken})),204,'EZ4 independent logout');
  } finally { await m.dispose(); }
});
