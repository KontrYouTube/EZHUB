import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const sha = text => createHash('sha256').update(text).digest('hex');
const now = () => new Date().toISOString();
const later = ms => new Date(Date.now() + ms).toISOString();
const adminOrigin = 'https://admin.localhost';
const inbox = '/api/v1/admin/support-chat';

test('real support-chat routes keep each player session separate and notify the private desk', {timeout:120_000}, async () => {
  const bundle = await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',
    target:'es2022',external:['cloudflare:workers']});
  const {publicKey,privateKey} = generateKeyPairSync('rsa',{modulusLength:3072,
    publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
  const shared = {MODE:'production',ADMIN_LOGIN_MODE:'application',PRIVATE_FEATURES:'1',CASHIERS_ENABLED:'1',
    FLEXIBLE_ACCOUNTS:'1',ADMIN_HOST:'admin.localhost',DEVICE_HOST:'device.localhost',ADMIN_ORIGIN:adminOrigin,
    CLUB_ID:randomUUID(),CLUB_KEY_HASH:'fixture',JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey};
  const base = {script:bundle.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:randomUUID()}};
  const mf = new Miniflare(convertV4MiniflareOptions({workers:[
    {...base,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{
      HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
    {...base,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{
      HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},
      AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
  ]}));
  const sockets=[];
  try {
    const db=await mf.getD1Database('DB','device');
    const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
    for(const file of readdirSync('migrations-production').filter(name=>name.endsWith('.sql')).sort()){
      await db.batch(readFileSync('migrations-production/'+file,'utf8').split(/;\s*(?:\n|$)/)
        .map(sql=>sql.trim()).filter(Boolean).map(sql=>db.prepare(sql)));
    }
    const device=await mf.getWorker('device'), admin=await mf.getWorker('admin');
    const adminId=randomUUID(), cashierId=randomUUID(), at=now();
    const adminToken='pa_remember_v1_'+randomUUID(), cashierToken='pcash_remember_v1_'+randomUUID();
    await run("INSERT INTO users(id,username,role,display_name) VALUES(?,'admin','admin','Fixture admin')",adminId);
    await run('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,1,?,?)',
      sha(adminToken),adminId,at,at);
    await run("INSERT INTO cashiers(id,username,login_name,password_hash,display_name) VALUES(?,'cashier.fixture','cashier.fixture','fixture','Fixture cashier')",cashierId);
    await run('INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) VALUES(?,?,1,?,?)',
      sha(cashierToken),cashierId,at,at);
    async function newSession(seat, user, userToken, sessionId=randomUUID()){
      await run('INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES(?,?,?,?)',sessionId,seat.id,user,now());
      await run('INSERT INTO user_tokens(token_hash,user_id,pc_id,session_id,auth_version,expires_at) VALUES(?,?,?,?,1,?)',
        sha(userToken),user,seat.id,sessionId,later(600_000));
      return sessionId;
    }
    async function add(n){
      const id=randomUUID(), user=randomUUID(), userToken='p_fixture_'+randomUUID(), secret=randomBytes(32);
      await run('INSERT INTO devices(id,hwid,machine_name,number,ip_address,mac_address,agent_version,hardware,approved,credentials_version,signing_secret) VALUES(?,?,?,?,?,?,?,?,1,1,?)',
        id,id,'EZ'+n,n,'127.0.0.1','02:00:00:00:00:0'+n,'fixture','{}',secret.toString('base64'));
      await run("INSERT INTO users(id,username,role,display_name) VALUES(?,?,'member','Fixture guest')",user,'ez'+n);
      const sessionId=await newSession({id},user,userToken);
      return {id,user,userToken,secret,sessionId};
    }
    const a=await add(1), b=await add(2);
    const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
    function tokenFor(seat){
      const iat=Math.floor(Date.now()/1000);
      const unsigned=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:'clubshell-server',aud:'club-agent',sub:seat.id,
        club:shared.CLUB_ID,hwid:seat.id,role:'agent',cv:1,jti:randomUUID(),iat,nbf:iat,exp:iat+600});
      return unsigned+'.'+sign('RSA-SHA256',Buffer.from(unsigned),privateKey).toString('base64url');
    }
    function signed(seat,path,{method='GET',body,userToken=seat.userToken,token=seat.token,upgrade=false}={}){
      const time=String(Math.floor(Date.now()/1000));
      const signature=createHmac('sha256',seat.secret).update(time+method+path+sha(body??'')).digest('hex');
      return device.fetch('https://device.localhost'+path,{
        method,headers:{Authorization:'Bearer '+token,'X-Timestamp':time,'X-Signature':signature,
          ...(userToken?{'X-User-Token':userToken}:{}),...(body?{'Content-Type':'application/json'}:{}),
          ...(upgrade?{Upgrade:'websocket','Sec-WebSocket-Protocol':'clubshell.v1'}:{})},...(body?{body}:{})});
    }
    async function connect(seat,token=tokenFor(seat)){
      const response=await signed(seat,'/ws/agent?nonce='+randomBytes(16).toString('hex')+'&supportChat=1',
        {token,upgrade:true});
      assert.equal(response.status,101,response.status===101?'':await response.text());
      const ws=response.webSocket; assert.ok(ws); sockets.push(ws);
      const message=new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(new Error('No private support-chat epoch')),4_000);
        ws.addEventListener('message',event=>{clearTimeout(timeout);resolve(JSON.parse(event.data));},{once:true});
      });
      ws.accept();
      const frame=await message;
      assert.deepEqual(Object.keys(frame).sort(),['epoch','type']);
      assert.equal(frame.type,'supportChatReady');
      return {...seat,token,epoch:frame.epoch};
    }
    const g1=await connect(a), g2=await connect(b);
    const path=(id,epoch)=>'/api/v1/agents/'+id+'/support-chat/'+epoch;
    const guest=(seat,{epoch=seat.epoch,pc=seat.id,body,...opts}={})=>signed(seat,path(pc,epoch),
      {method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{}),...opts});
    const desk=(suffix='',{token=adminToken,body,origin=adminOrigin}={})=>admin.fetch(adminOrigin+inbox+suffix,
      {method:body?'POST':'GET',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(origin?{Origin:origin}:{}),
        ...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    async function json(response,status=200){
      const value=await response;
      assert.equal(value.status,status,await value.clone().text());
      assert.match(value.headers.get('cache-control')??'',/no-store/);
      return value.json();
    }

    assert.deepEqual(await json(desk()),{threads:[]});
    assert.equal((await desk('',{token:null})).status,401);
    assert.deepEqual(await json(guest(g1)),{sessionId:a.sessionId,messages:[]});
    assert.equal((await guest(g1,{userToken:null})).status,401);
    assert.equal((await guest(g1,{userToken:g2.userToken})).status,401,'foreign guest token');
    assert.equal((await guest(g1,{token:tokenFor(a)})).status,409,'signed but not the socket credential');
    assert.equal((await guest(g1,{pc:b.id,epoch:g2.epoch})).status,403,'cannot address another seat');
    assert.equal((await guest(g1,{epoch:g2.epoch})).status,409,'foreign epoch');
    assert.equal((await guest(g1,{body:{id:randomUUID(),text:'test',pcId:b.id}})).status,400,'target is not client-controlled');
    assert.equal((await guest(g1,{body:{id:randomUUID(),text:'a'.repeat(501)}})).status,400);
    for(const text of ['x\ry','x\ud800y','x\u0000y'])
      assert.equal((await guest(g1,{body:{id:randomUUID(),text}})).status,400,'payload must be readable by all clients');
    assert.equal((await guest(g1,{body:{id:'00000000-0000-0000-0000-000000000000',text:'malformed fixture'}})).status,400);
    const msg={id:randomUUID(),text:'<script>fixture markup, stored only as plain text</script>'};
    const submitted=await json(guest(g1,{body:msg}));
    assert.equal(submitted.sessionId,a.sessionId);
    assert.deepEqual(submitted.messages.map(({id,direction,text})=>({id,direction,text})),[{...msg,direction:'guest'}]);
    assert.equal((await json(guest(g1,{body:msg}))).messages.length,1,'idempotent retry');
    assert.equal((await guest(g1,{body:{...msg,text:'different'}})).status,409);
    assert.deepEqual(await json(guest(g2)),{sessionId:b.sessionId,messages:[]});

    const list=(await json(desk('',{token:cashierToken}))).threads;
    assert.deepEqual(list.map(({id,pcId,number,unreadCount})=>({id,pcId,number,unreadCount})),
      [{id:a.sessionId,pcId:a.id,number:1,unreadCount:1}]);
    assert.equal((await desk('/'+b.sessionId)).status,404,'cannot start an arbitrary remote dialog');
    const transcript=await json(desk('/'+a.sessionId,{token:cashierToken}));
    assert.equal(transcript.messages[0].text,msg.text);
    const reply={id:randomUUID(),text:'Ответ кассы: тестовое сообщение.'};
    assert.equal((await desk('/'+a.sessionId,{body:reply,origin:null})).status,403,'mutations require approved Origin');
    assert.equal((await json(desk('/'+a.sessionId,{token:cashierToken,body:reply}))).messages.length,2);
    assert.equal((await json(desk('/'+a.sessionId,{token:cashierToken,body:reply}))).messages.length,2);
    assert.equal((await guest(g1,{body:reply})).status,409,'guest cannot reuse a staff ID and poison transcript');
    assert.equal((await json(guest(g1))).messages[1].text,reply.text);
    assert.equal((await json(guest(g2))).messages.length,0);
    assert.equal((await desk('/'+a.sessionId+'/seen',{token:cashierToken,body:{throughId:reply.id}})).status,404);
    assert.equal((await desk('/'+a.sessionId+'/seen',{token:cashierToken,body:{throughId:msg.id}})).status,204);
    assert.equal((await json(desk())).threads[0].unreadCount,0);

    for(let i=0;i<4;i++) await json(guest(g1,{body:{id:randomUUID(),text:'bounded fixture '+i}}));
    assert.equal((await guest(g1,{body:{id:randomUUID(),text:'one too many'}})).status,429);
    assert.equal((await json(guest(g1,{body:msg}))).messages.length,6,'idempotent retry remains safe during rate limit');

    const rotated=await connect(a,g1.token);
    assert.equal((await guest(g1)).status,409,'same JWT, replaced exact socket');
    assert.equal((await json(guest(rotated))).messages.length,6,'same player and new authorized epoch');
    await run('DELETE FROM user_tokens WHERE token_hash=?',sha(a.userToken));
    assert.equal((await guest(rotated)).status,401,'revoked guest token');
    await run('UPDATE sessions SET ended_at=? WHERE id=?',now(),a.sessionId);
    assert.equal((await db.prepare('SELECT count(*) AS n FROM support_chat_messages').first()).n,0,'session close purges transcript');
    assert.deepEqual(await json(desk()),{threads:[]});
    assert.equal((await desk('/'+a.sessionId)).status,404);
    const newToken='p_fixture_'+randomUUID();
    const replacement=await newSession(a,a.user,newToken);
    assert.deepEqual(await json(guest(rotated,{userToken:newToken})),{sessionId:replacement,messages:[]});
    assert.equal((await desk('/'+a.sessionId,{body:reply})).status,404,'cannot reply to old occupant');

    const old=await json(guest(rotated,{userToken:newToken,body:{id:randomUUID(),text:'Old fixture'}}));
    await run('UPDATE support_chat_messages SET created_at=? WHERE id=?',later(-24*60*60_000-1000),old.messages[0].id);
    assert.deepEqual(await json(desk()),{threads:[]},'expired transcripts are not visible before cleanup');
    assert.equal((await json(guest(rotated,{userToken:newToken}))).messages.length,0);
    const opener={id:randomUUID(),text:'A genuine simulated guest request that must not vanish'};
    await json(guest(g2,{body:opener}));
    await db.batch(Array.from({length:49},(_,i)=>db.prepare(
      "INSERT INTO support_chat_messages(session_id,id,direction,text,created_at) VALUES(?,?,'staff',?,?)")
      .bind(b.sessionId,randomUUID(),'Earlier synthetic staff reply '+i,later(-20_000))));
    const sustained=await json(desk('/'+b.sessionId,{body:{id:randomUUID(),text:'A further synthetic reply'}}));
    assert.equal(sustained.messages.length,50,'bounded even with many replies');
    assert.equal(sustained.messages[0].id,opener.id,'keep latest guest anchor until TTL or session end');
    assert.equal((await json(desk())).threads[0].id,b.sessionId,'desk never loses an active request due only to staff replies');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM device_commands').first()).n,0,'no generic command writes');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM club_events').first()).n,0,'no chat text in generic events');
  } finally {
    for(const ws of sockets){try{ws.close();}catch{/* already closed */}}
    await mf.dispose();
  }
});
