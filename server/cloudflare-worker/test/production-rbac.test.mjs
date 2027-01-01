import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { build } from 'esbuild';
import { Miniflare,convertV4MiniflareOptions } from 'miniflare';
import { createHash,createHmac,generateKeyPairSync,pbkdf2Sync,randomBytes,randomUUID } from 'node:crypto';
import { readdirSync,readFileSync } from 'node:fs';
const migrations=readdirSync('migrations-production').filter(f=>f.endsWith('.sql')).sort();
const sql=f=>readFileSync('migrations-production/'+f,'utf8');
const migration=n=>migrations.find(f=>f.startsWith(n+'_'));
const sha=x=>createHash('sha256').update(x).digest('hex');
const passwordHash=p=>{const salt=randomBytes(16);return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(p,salt,210000,32,'sha256').toString('base64');};
test('transactional migration preserves every dependent row, indexes, constraints and FKs',()=>{
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON');
 try{
  for(const f of migrations.slice(0,9))db.exec(sql(f));
  const t=new Date().toISOString();
  db.prepare('INSERT INTO devices(id,hwid,machine_name,number) VALUES(?,?,?,?)').run('pc','hw','EZ1',1);
  for(const name of ['admin','ez1','ez2','ez3','ez4','ez5'])db.prepare('INSERT INTO users(id,username,role,password_hash,display_name,account_edit_id) VALUES(?,?,?,?,?,?)').run(name,name,name==='admin'?'admin':'member','fixture-placeholder',name,'edit-'+name);
  db.prepare('INSERT INTO cashiers(id,username,password_hash,display_name) VALUES(?,?,?,?)').run('c','cashier.demo','fixture-placeholder','Cashier');
  db.prepare('INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES(?,?,?,?)').run('s','pc','ez1',t);
  db.prepare('INSERT INTO user_tokens(token_hash,user_id,pc_id,session_id,auth_version,expires_at) VALUES(?,?,?,?,?,?)').run('user-token','ez1','pc','s',1,t);
  db.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run('fixture-token','admin',1,t,t);
  db.prepare('INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run('cashier-token','c',1,t,t);
  db.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at,cashier_id) VALUES(?,?,?,?,?,?)').run('a','fixture','admin','pc',t,'c');
  db.prepare('INSERT INTO club_events(id,kind,user_id,pc_id,at,cashier_id) VALUES(?,?,?,?,?,?)').run('ce','fixture','admin','pc',t,'c');
  db.prepare("INSERT INTO admin_calls(id,pc_id,user_id,category,source,at,received_at,status,acked_by,acked_by_cashier_id) VALUES(?,?,?,?,?,?,?,'acked',?,?)").run('call','pc','ez1','help','fixture',t,t,'admin','c');
  db.prepare('INSERT INTO player_prefs(user_id,prefs_json,updated_at) VALUES(?,?,?)').run('ez1','{}',t);
  db.prepare('INSERT INTO session_events(session_id,event_id,pc_id,type,at) VALUES(?,?,?,?,?)').run('s','ev','pc','fixture',t);
  db.prepare('INSERT INTO game_launch_reports(id,pc_id,user_id,game_id,at,report_json) VALUES(?,?,?,?,?,?)').run('g','pc','ez1','fixture',t,'{}');
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(x=>x.name);
  const snapshot=()=>Object.fromEntries(tables.map(n=>[n,db.prepare('SELECT * FROM '+n+' ORDER BY rowid').all()]));
  const before=snapshot(),indexes=()=>db.prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all();
  const beforeIndexes=indexes();
  db.exec('BEGIN');db.exec(sql(migration('0010')));db.exec('COMMIT');
  assert.deepEqual(snapshot(),before);
  assert.deepEqual(indexes(),beforeIndexes);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'old_0010_%'").get().n,0);
  assert.throws(()=>db.prepare("UPDATE users SET role='member' WHERE username='admin'").run());
  assert.throws(()=>db.prepare("UPDATE users SET banned=1 WHERE username='admin'").run());
  assert.throws(()=>db.prepare("UPDATE users SET role='cashier' WHERE username='ez1'").run());
  db.prepare('INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)').run('w','other','member','other');
  db.prepare('UPDATE users SET role=? WHERE username=?').run('admin','other');
  assert.equal(db.prepare("SELECT role FROM users WHERE username='other'").get().role,'admin');
  const beforeCashier=db.prepare('SELECT * FROM cashiers').get();
  db.exec('BEGIN');db.exec(sql(migration('0011')));db.exec('COMMIT');
  assert.deepEqual({...db.prepare('SELECT * FROM cashiers').get()},{...beforeCashier,login_name:beforeCashier.username,deleted_at:null});
  db.exec('BEGIN');db.exec(sql(migration('0012')));db.exec('COMMIT');
  assert.equal(db.prepare('SELECT archived_username FROM cashiers').get().archived_username,null);
  assert.equal(db.prepare("SELECT archived_username FROM users WHERE username='admin'").get().archived_username,null);
  db.exec('BEGIN');db.exec(sql(migration('0013')));db.exec('COMMIT');
  assert.equal(db.prepare('SELECT count(*) n FROM enrollment_keys').get().n,0);
  db.exec('BEGIN');db.exec(sql(migration('0014')));db.exec('COMMIT');
  assert.equal(db.prepare('SELECT pin_hash FROM desktop_exit_pin').get().pin_hash,null);

  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);

 }finally{db.close();}
});
test('public production app login and cashier RBAC with actual isolated Worker', {timeout:120000},async()=>{
 const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
 const key='fixture-enroll-'+randomUUID(),adminHost='admin.localhost',deviceHost='device.localhost',origin='https://'+adminHost;
 const shared={MODE:'production',FLEXIBLE_ACCOUNTS:'1',PRIVATE_FEATURES:'1',PRIVATE_USAGE:'1',CASHIERS_ENABLED:'1',ADMIN_LOGIN_MODE:'application',DEVICE_HOST:deviceHost,ADMIN_HOST:adminHost,ADMIN_ORIGIN:origin,
  CLUB_ID:randomUUID(),CLUB_KEY_HASH:sha(key),JWT_PRIVATE_KEY:privateKey,JWT_PUBLIC_KEY:publicKey};
 const common={script:compiled.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:randomUUID()}};
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
   {...common,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
   {...common,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
 ]}));
 try{
  const db=await mf.getD1Database('DB','device');for(const f of migrations.slice(0,9)){for(const piece of sql(f).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(piece).run();}
  const password='A',cashierPass='C',changed='D';
  for(const n of ['admin','ez1','ez2','ez3','ez4','ez5'])await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(randomUUID(),n,n==='admin'?'admin':'member',passwordHash(password),n).run();
  const oldUser=(await db.prepare("SELECT id FROM users WHERE username='ez5'").first()).id,oldAdmin=(await db.prepare("SELECT id FROM users WHERE username='admin'").first()).id,oldPc=randomUUID(),oldSession=randomUUID(),oldCashier=randomUUID();
  const atOld='2020-01-01T00:00:00.000Z';
  await db.batch([
   db.prepare('INSERT INTO devices(id,hwid,machine_name,number) VALUES(?,?,?,?)').bind(oldPc,'legacy-hw','Legacy EZ5',5),
   db.prepare('INSERT INTO cashiers(id,username,password_hash,display_name) VALUES(?,?,?,?)').bind(oldCashier,'legacy.cashier',passwordHash('L'),'Legacy cashier'),
   db.prepare('INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES(?,?,?,?)').bind(oldSession,oldPc,oldUser,atOld),
   db.prepare('INSERT INTO user_tokens(token_hash,user_id,pc_id,session_id,auth_version,expires_at) VALUES(?,?,?,?,?,?)').bind('old-user-token',oldUser,oldPc,oldSession,1,atOld),
   db.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').bind('old-admin-token',oldAdmin,1,atOld,atOld),
   db.prepare('INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').bind('old-cashier-token',oldCashier,1,atOld,atOld),
   db.prepare('INSERT INTO auth_events(id,kind,user_id,pc_id,at,cashier_id) VALUES(?,?,?,?,?,?)').bind(randomUUID(),'fixture',oldAdmin,oldPc,atOld,oldCashier),
   db.prepare('INSERT INTO club_events(id,kind,user_id,pc_id,at,cashier_id) VALUES(?,?,?,?,?,?)').bind(randomUUID(),'fixture',oldAdmin,oldPc,atOld,oldCashier),
   db.prepare("INSERT INTO admin_calls(id,pc_id,user_id,category,source,at,received_at,status,acked_by,acked_by_cashier_id) VALUES(?,?,?,?,?,?,?,'acked',?,?)").bind(randomUUID(),oldPc,oldUser,'help','fixture',atOld,atOld,oldAdmin,oldCashier),
   db.prepare('INSERT INTO player_prefs(user_id,prefs_json,updated_at) VALUES(?,?,?)').bind(oldUser,'{}',atOld),
   db.prepare('INSERT INTO session_events(session_id,event_id,pc_id,type,at) VALUES(?,?,?,?,?)').bind(oldSession,'old-event',oldPc,'fixture',atOld),
   db.prepare('INSERT INTO game_launch_reports(id,pc_id,user_id,game_id,at,report_json) VALUES(?,?,?,?,?,?)').bind(randomUUID(),oldPc,oldUser,'fixture',atOld,'{}')
  ]);
  const tables=(await db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE '_cf_%' ORDER BY name").all()).results.map(x=>x.name);
  const snapshot=async()=>{const result={};for(const n of tables)result[n]=(await db.prepare('SELECT * FROM '+n+' ORDER BY rowid').all()).results;return result;};
  const oldSnapshot=await snapshot();
  const indexes=async()=>(await db.prepare("SELECT name,tbl_name,sql FROM sqlite_schema WHERE type='index' AND sql IS NOT NULL ORDER BY name").all()).results,oldIndexes=await indexes();
  await db.batch(sql(migration('0010')).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));
  assert.deepEqual(await snapshot(),oldSnapshot);
  assert.deepEqual(await indexes(),oldIndexes);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);
  assert.equal((await db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'old_0010_%' OR name='migration_0010_guard'").first()).n,0);

  assert.equal((await db.prepare('SELECT count(*) n FROM users').first()).n,6);
  await db.batch(sql(migration('0011')).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));
  const legacyCashier=(await db.prepare('SELECT * FROM cashiers WHERE id=?').bind(oldCashier).first());
  assert.equal(legacyCashier.login_name,legacyCashier.username);assert.equal(legacyCashier.deleted_at,null);
  await db.batch(sql(migration('0012')).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));
  assert.equal((await db.prepare('SELECT archived_username FROM cashiers WHERE id=?').bind(oldCashier).first()).archived_username,null);
  await db.batch(sql(migration('0013')).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));
  assert.equal((await db.prepare('SELECT count(*) n FROM enrollment_keys').first()).n,0);
  await db.batch(sql(migration('0014')).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));
  assert.equal((await db.prepare('SELECT pin_hash FROM desktop_exit_pin').first()).pin_hash,null);
  for(const n of ['0015','0016','0017'])await db.batch(sql(migration(n)).split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(x=>db.prepare(x)));

  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results,[]);

  const aa=await mf.getWorker('admin'),da=await mf.getWorker('device');
  const send=async(worker,path,method='GET',data,headers={})=>{
   const body=data===undefined?undefined:typeof data==='string'?data:JSON.stringify(data);
   const admin=worker===aa;
   return worker.fetch((admin?origin:'https://'+deviceHost)+path,{method,headers:{...(admin?{'origin':origin,'CF-Connecting-IP':'203.0.113.8'}:{}),...(body!==undefined?{'content-type':'application/json'}:{}),...headers},...(body===undefined?{}:{body})});
  };
  const expect=async(resp,status)=>{const body=await resp.text();assert.equal(resp.status,status,body.slice(0,250));return body?JSON.parse(body):null;};
  const web=token=>({Authorization:'Bearer '+token});
  const accounts='/api/v1/admin/private-accounts',login='/api/v1/admin/private-login',bootstrap='/api/v1/admin/private-bootstrap';
  for(const p of ['/api/v1/admin/me',accounts,'/api/v1/admin/pcs','/api/v1/admin/overview','/api/v1/admin/club','/api/v1/admin/private-apps','/api/v1/admin/policy','/api/v1/admin/home-usage','/api/v1/admin/download-requests','/api/v1/admin/private-events'])
   await expect(await send(aa,p),401);
  await expect(await send(aa,login,'POST',{username:'admin',password},{origin:'https://wrong.localhost'}),403);
  await expect(await send(aa,login,'POST',{username:'admin',password:'bad'}),401);
  await db.prepare("UPDATE users SET password_hash=? WHERE username='admin'").bind(passwordHash('')).run();
  await expect(await send(aa,login,'POST',{username:'admin',password:''}),401);
  await db.prepare("UPDATE users SET password_hash=? WHERE username='admin'").bind(passwordHash(password)).run();
  await expect(await send(aa,bootstrap),200);
  await expect(await send(aa,bootstrap,'POST',{ownerPin:'fake',password}),401);
  const admin=await expect(await send(aa,login,'POST',{username:'admin',password}),200);
  assert.equal(admin.staff.role,'admin');const a=web(admin.token);
  // More than one day since login and hours of inactivity should not eject the cashier on the private console.
  const hash=sha(admin.token);
  const twoDays=new Date(Date.now()-2*86400000).toISOString();
  await db.prepare('UPDATE admin_tokens SET created_at=?,last_used_at=? WHERE token_hash=?').bind(twoDays,twoDays,hash).run();
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,a),200);
  const legacyToken='pa_fixture_legacy_no_revival';
  const adminRecord=await db.prepare('SELECT id,auth_version FROM users WHERE username=?').bind('admin').first();
  await db.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').bind(sha(legacyToken),adminRecord.id,adminRecord.auth_version,twoDays,twoDays).run();
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(legacyToken)),401);
  const globalAdmin='web:account:admin',globalCashier='web:account:cashier.demo';
  const attempts=async scope=>(await db.prepare('SELECT attempts FROM auth_attempts WHERE scope=?').bind(scope).first())?.attempts;
  assert.equal(await attempts(globalAdmin),undefined);
  await expect(await send(aa,accounts,'POST',{username:'guest.custom',password:'G',role:'member',action:'create'},a),200);
  const secondary=await expect(await send(aa,accounts,'POST',{username:'admin.second',password:'S',role:'admin',action:'create'},a),200);
  const loginSecond=await expect(await send(aa,login,'POST',{username:'admin.second',password:'S'}),200);
  assert.equal(loginSecond.staff.role,'admin');const a2=web(loginSecond.token);
  const list=await expect(await send(aa,accounts,'GET',undefined,a2),200);assert.equal(list.manageable,true);assert.equal(list.allowFlexibleAccounts,true);
  assert.ok(list.items.some(x=>x.username==='guest.custom'&&x.role==='member'));
  await expect(await send(aa,login,'POST',{username:'guest.custom',password:'G'}),401);
  await expect(await send(aa,accounts,'POST',{username:'admin',role:'member',action:'edit'},a2),403);
  await expect(await send(aa,accounts,'POST',{username:'admin',password:'X',action:'edit'},a2),403);
  const extra=await expect(await send(aa,accounts,'POST',{username:'player.second',password:'P',role:'member',action:'create'},a2),200);
  await expect(await send(aa,accounts,'POST',{username:'admin.third',password:'T',role:'admin',action:'create'},a2),200);
  await expect(await send(aa,accounts,'POST',{username:'cashier.second',password:'Q',role:'cashier',action:'create'},a2),200);
  await expect(await send(aa,accounts,'POST',{username:'cashier.second',password:'X',role:'member',action:'create'},a2),409);
  await expect(await send(aa,accounts,'POST',{username:'player.second',role:'admin',action:'edit'},a2),200);
  await expect(await send(aa,accounts,'POST',{username:'admin.second',role:'member',action:'edit'},a2),403);
  await expect(await send(aa,accounts,'POST',{username:'admin.second',action:'delete'},a2),403);
  await expect(await send(aa,accounts,'POST',{username:'admin',action:'delete'},a),403);
  const thirdBefore=await db.prepare("SELECT id,password_hash FROM users WHERE username='admin.third'").first();
  const thirdAdminLogin=await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),200);
  const thirdCash=await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'cashier',action:'edit'},a2),200);
  assert.notEqual(thirdCash.id,thirdBefore.id);
  const thirdCashHash=await db.prepare("SELECT password_hash FROM cashiers WHERE login_name='admin.third'").first();
  assert.equal(thirdCashHash.password_hash,thirdBefore.password_hash);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(thirdAdminLogin.token)),401);
  const thirdCashLogin=await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),200);
  assert.equal(thirdCashLogin.staff.role,'cashier');
  await expect(await send(aa,accounts,'POST',{username:'admin.second',action:'delete'},web(thirdCashLogin.token)),401);
  const thirdMember=await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'member',action:'edit'},a2),200);
  assert.equal(thirdMember.id,thirdBefore.id);
  assert.equal((await db.prepare("SELECT password_hash FROM users WHERE username='admin.third'").first()).password_hash,thirdBefore.password_hash);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(thirdCashLogin.token)),401);
  await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),401);
  const fixedOriginal=await db.prepare("SELECT id,password_hash FROM users WHERE username='ez1'").first();
  await expect(await send(aa,accounts,'POST',{username:'ez1',role:'cashier',action:'edit'},a),200);
  const fixedList=await expect(await send(aa,accounts,'GET',undefined,a),200);
  assert.deepEqual(fixedList.items.filter(x=>x.username==='ez1').map(x=>x.role),['cashier']);
  const fixedCash=await expect(await send(aa,login,'POST',{username:'ez1',password},),200);assert.equal(fixedCash.staff.role,'cashier');
  const fixedBack=await expect(await send(aa,accounts,'POST',{username:'ez1',role:'member',action:'edit'},a),200);
  assert.equal(fixedBack.id,fixedOriginal.id);
  assert.equal((await db.prepare("SELECT password_hash FROM users WHERE username='ez1'").first()).password_hash,fixedOriginal.password_hash);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(fixedCash.token)),401);
  const promoted=await expect(await send(aa,login,'POST',{username:'player.second',password:'P'}),200);
  await expect(await send(aa,accounts,'POST',{username:'player.second',role:'member',action:'edit'},a2),200);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(promoted.token)),401);
  // Exhaust destination capacity to force the atomic guard to roll back the source retirement.
  const cap=(await db.prepare("SELECT count(*) n FROM cashiers WHERE deleted_at IS NULL").first()).n;
  await db.batch(Array.from({length:50-cap},(_,i)=>db.prepare('INSERT INTO cashiers(id,username,login_name,password_hash,display_name) VALUES(?,?,?,?,?)').bind(randomUUID(),'fixture.cap.'+i,'fixture.cap.'+i,'not-a-live-credential','Fixture capacity')));
  const beforeCap=await db.prepare("SELECT id,role,password_hash,auth_version,deleted_at FROM users WHERE username='player.second'").first();
  await expect(await send(aa,accounts,'POST',{username:'player.second',role:'cashier',action:'edit'},a2),409);
  assert.deepEqual(await db.prepare("SELECT id,role,password_hash,auth_version,deleted_at FROM users WHERE username='player.second'").first(),beforeCap);
  assert.equal((await db.prepare("SELECT count(*) n FROM cashiers WHERE login_name='player.second'").first()).n,0);
  assert.equal((await db.prepare('SELECT count(*) n FROM account_transition_guard').first()).n,0);
  await db.prepare("DELETE FROM cashiers WHERE login_name LIKE 'fixture.cap.%'").run();

  await expect(await send(aa,accounts,'POST',{username:'cashier.demo',password:'',role:'cashier',action:'create'},a),400);
  const created=await expect(await send(aa,accounts,'POST',{username:'cashier.demo',displayName:'Cashier Demo',password:cashierPass,role:'cashier',action:'create'},a),200);
  assert.equal(created.role,'cashier');
  await db.prepare("UPDATE cashiers SET password_hash=? WHERE COALESCE(login_name,username)='cashier.demo'").bind(passwordHash('')).run();
  await expect(await send(aa,login,'POST',{username:'cashier.demo',password:''}),401);
  await db.prepare("UPDATE cashiers SET password_hash=? WHERE COALESCE(login_name,username)='cashier.demo'").bind(passwordHash(cashierPass)).run();
  const loginCashier=await expect(await send(aa,login,'POST',{username:'cashier.demo',password:cashierPass}),200);
  assert.equal(loginCashier.staff.role,'cashier');assert.ok(loginCashier.token.startsWith('pcash_'));const c=web(loginCashier.token);
  await db.prepare('UPDATE cashier_tokens SET created_at=?,last_used_at=? WHERE token_hash=?').bind(twoDays,twoDays,sha(loginCashier.token)).run();
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,c),200);
  assert.equal(await attempts(globalCashier),undefined);
  for(let i=1;i<=4;i++)await expect(await send(aa,login,'POST',{username:'admin',password:'wrong'},{'CF-Connecting-IP':'198.51.100.'+i}),401);
  assert.equal(await attempts(globalAdmin),4);
  await expect(await send(aa,login,'POST',{username:'admin',password},{'CF-Connecting-IP':'198.51.100.20'}),200);
  assert.equal(await attempts(globalAdmin),undefined);
  for(let i=1;i<=5;i++)await expect(await send(aa,login,'POST',{username:'admin',password:'wrong'},{'CF-Connecting-IP':'192.0.2.'+i}),401);
  assert.equal(await attempts(globalAdmin),5);
  await expect(await send(aa,login,'POST',{username:'admin',password},{'CF-Connecting-IP':'192.0.2.20'}),401);
  assert.equal(await attempts(globalAdmin),5);
  await expect(await send(aa,login,'POST',{username:'cashier.demo',password:cashierPass},{'CF-Connecting-IP':'192.0.2.30'}),200);
  await db.prepare('UPDATE auth_attempts SET window_at=? WHERE scope=?').bind(Date.now()-16*60000,globalAdmin).run();
  await expect(await send(aa,login,'POST',{username:'admin',password},{'CF-Connecting-IP':'192.0.2.21'}),200);
  assert.equal(await attempts(globalAdmin),undefined);
  const me=await expect(await send(aa,'/api/v1/admin/me','GET',undefined,c),200);assert.equal(me.staff.role,'cashier');
  for(const method of ['GET','POST','PUT','DELETE','PATCH'])await expect(await send(aa,accounts,method,method==='GET'?undefined:{username:'admin',password:changed,role:'admin'},c),401);
  await expect(await send(aa,bootstrap,'GET',undefined,c),403);
  await expect(await send(aa,bootstrap,'POST',{ownerPin:'fake',password},c),403);
  const board=await expect(await send(aa,'/api/v1/admin/overview','GET',undefined,c),200);assert.deepEqual(board.users,[]);
  for(const p of ['/api/v1/admin/pcs','/api/v1/admin/club','/api/v1/admin/policy','/api/v1/admin/home-usage','/api/v1/admin/download-requests','/api/v1/admin/private-events'])
   await expect(await send(aa,p,'GET',undefined,c),200);
  const catalog=await expect(await send(aa,'/api/v1/admin/private-apps','GET',undefined,c),200),epic=catalog.items.find(x=>x.title==='Epic Games Launcher');
  const enabled=await expect(await send(aa,'/api/v1/admin/private-apps','PUT',{id:epic.id,enabled:true,version:catalog.version},c),200);
  assert.equal(enabled.items.find(x=>x.id===epic.id).enabled,true);
  const branding=await expect(await send(aa,'/api/v1/admin/club','PATCH',{branding:{clubName:'Fixture Club'}},c),200);assert.equal(branding.branding.clubName,'Fixture Club');
  const reg={hwid:'fixture-device-hwid',machineName:'Fixture-PC',agentVersion:'1.0.35',ipAddress:'192.0.2.10',macAddress:'00:00:00:00:00:01',hardware:{}};
  await expect(await send(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':key}),403);
  await db.prepare('UPDATE devices SET approved=1 WHERE hwid=?').bind(reg.hwid).run();
  const d=await expect(await send(da,'/api/v1/agents/register','POST',reg,{'X-Club-Key':key}),200);
  const signed=(method,path,body)=>{const timestamp=Math.floor(Date.now()/1000).toString();return {Authorization:'Bearer '+d.accessToken,'X-Timestamp':timestamp,'X-Signature':createHmac('sha256',Buffer.from(d.signingSecret,'base64')).update(timestamp+method+path+sha(body)).digest('hex')};};
  const verifyPath='/api/v1/auth/admin-verify',badAuth=JSON.stringify({username:'cashier.demo',password:cashierPass});
  await expect(await send(da,verifyPath,'POST',badAuth,signed('POST',verifyPath,badAuth)),403);
  const secondAuth=JSON.stringify({username:'admin.second',password:'S'});
  await expect(await send(da,verifyPath,'POST',secondAuth,signed('POST',verifyPath,secondAuth)),200);
  const memberAuth=JSON.stringify({username:'guest.custom',password:'G'});
  await expect(await send(da,verifyPath,'POST',memberAuth,signed('POST',verifyPath,memberAuth)),403);
  const playerPath='/api/v1/auth/login',badPlayer=JSON.stringify({kind:'password',username:'cashier.demo',password:cashierPass,pcId:d.pcId,hwid:reg.hwid});
  await expect(await send(da,playerPath,'POST',badPlayer,signed('POST',playerPath,badPlayer)),401);
  const policyPath='/api/v1/admin/pcs/'+d.pcId+'/download-policy';
  await expect(await send(aa,policyPath,'PATCH',{allowGuestDownloads:true},c),200);
  assert.equal((await db.prepare('SELECT cashier_id FROM club_events WHERE kind=? ORDER BY at DESC LIMIT 1').bind('pcDownloadsAllowed').first()).cashier_id,created.id);
  const callId=randomUUID(),at=new Date().toISOString();await db.prepare("INSERT INTO admin_calls(id,pc_id,category,source,at,received_at,status) VALUES(?,?,?,?,?,?,'open')").bind(callId,d.pcId,'help','fixture',at,at).run();
  await expect(await send(aa,'/api/v1/admin/calls/'+callId+'/ack','POST',{notify:false},c),200);
  assert.equal((await db.prepare('SELECT acked_by_cashier_id FROM admin_calls WHERE id=?').bind(callId).first()).acked_by_cashier_id,created.id);
  await expect(await send(aa,accounts,'POST',{username:'cashier.demo',role:'cashier',password:'',action:'edit'},a),400);
  await expect(await send(aa,accounts,'POST',{username:'cashier.demo',role:'cashier',password:changed,action:'edit'},a),200);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,c),401);
  const replacement=await expect(await send(aa,login,'POST',{username:'cashier.demo',password:changed}),200);
  await expect(await send(aa,'/api/v1/admin/logout','POST',{},web(replacement.token)),204);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(replacement.token)),401);
  const pureCashOld=await db.prepare('SELECT id,password_hash FROM cashiers WHERE id=?').bind(created.id).first();
  await expect(await send(aa,accounts,'POST',{username:'cashier.demo',action:'delete'},a2),200);
  const pureCashNew=await expect(await send(aa,accounts,'POST',{username:'cashier.demo',role:'cashier',password:changed,action:'create'},a2),200);
  assert.notEqual(pureCashNew.id,pureCashOld.id);
  const pureCashNewHash=await db.prepare('SELECT password_hash FROM cashiers WHERE id=?').bind(pureCashNew.id).first();
  assert.notEqual(pureCashNewHash.password_hash,pureCashOld.password_hash);
  const pureCashLogin=await expect(await send(aa,login,'POST',{username:'cashier.demo',password:changed}),200);
  assert.equal(pureCashLogin.staff.id,pureCashNew.id);
  assert.equal((await db.prepare('SELECT acked_by_cashier_id FROM admin_calls WHERE id=?').bind(callId).first()).acked_by_cashier_id,pureCashOld.id);

  await expect(await send(aa,accounts,'POST',{username:'ez1',role:'member',password:'',action:'edit'},a),400);
  await expect(await send(aa,accounts,'POST',{username:'ez1',role:'member',password:'E',action:'edit'},a),200);
  const thirdPlayer=JSON.stringify({kind:'password',username:'admin.third',password:'T',pcId:d.pcId,hwid:reg.hwid});
  const thirdSession=await expect(await send(da,playerPath,'POST',thirdPlayer,signed('POST',playerPath,thirdPlayer)),200);
  await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'admin',action:'edit'},a2),200);
  assert.ok((await db.prepare("SELECT ended_at FROM sessions WHERE user_id=? ORDER BY started_at DESC LIMIT 1").bind(thirdBefore.id).first()).ended_at);
  assert.equal((await db.prepare("SELECT count(*) n FROM user_tokens WHERE user_id=?").bind(thirdBefore.id).first()).n,0);
  const thirdAgain=await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),200);
  await expect(await send(aa,accounts,'POST',{username:'admin.third',action:'delete'},a2),200);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(thirdAgain.token)),401);
  await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),401);
  const removed=await expect(await send(aa,accounts,'GET',undefined,a2),200);assert.equal(removed.items.some(x=>x.username==='admin.third'),false);
  const archivedUserBefore=await db.prepare("SELECT id,password_hash FROM users WHERE username='admin.third'").first();
  const archivedCashBefore=await db.prepare("SELECT id,password_hash FROM cashiers WHERE login_name='admin.third'").first();
  assert.equal(archivedUserBefore.password_hash,null);assert.equal(archivedCashBefore.password_hash,'retired');
  const oldUserEvent=await db.prepare("SELECT id FROM auth_events WHERE user_id=? AND kind='privateAdminLogin' ORDER BY at DESC LIMIT 1").bind(archivedUserBefore.id).first();
  const oldCashEvent=await db.prepare("SELECT id FROM auth_events WHERE cashier_id=? AND kind='privateAdminLogin' ORDER BY at DESC LIMIT 1").bind(archivedCashBefore.id).first();
  const createdAgain=await expect(await send(aa,accounts,'POST',{username:'ADMIN.THIRD',role:'cashier',password:'N',action:'create'},a2),200);
  assert.notEqual(createdAgain.id,archivedCashBefore.id);assert.notEqual(createdAgain.id,archivedUserBefore.id);
  const archivedUserAfter=await db.prepare('SELECT archived_username,username,password_hash FROM users WHERE id=?').bind(archivedUserBefore.id).first();
  const archivedCashAfter=await db.prepare('SELECT archived_username,login_name,password_hash FROM cashiers WHERE id=?').bind(archivedCashBefore.id).first();
  assert.equal(archivedUserAfter.archived_username,'admin.third');assert.notEqual(archivedUserAfter.username,'admin.third');assert.equal(archivedUserAfter.password_hash,null);
  assert.equal(archivedCashAfter.archived_username,'admin.third');assert.notEqual(archivedCashAfter.login_name,'admin.third');assert.equal(archivedCashAfter.password_hash,'retired');
  await expect(await send(aa,login,'POST',{username:'admin.third',password:'T'}),401);
  const newThird=await expect(await send(aa,login,'POST',{username:'admin.third',password:'N'}),200);
  assert.equal(newThird.staff.id,createdAgain.id);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(thirdAgain.token)),401);
  await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'member',password:'X',action:'create'},a2),409);
  const newThirdUser=await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'member',action:'edit'},a2),200);
  assert.notEqual(newThirdUser.id,archivedUserBefore.id);
  const newThirdCash=await expect(await send(aa,accounts,'POST',{username:'admin.third',role:'cashier',action:'edit'},a2),200);
  assert.equal(newThirdCash.id,createdAgain.id);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(newThird.token)),401);
  const evidence=await db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').bind(archivedUserBefore.id).first();
  assert.ok(evidence.n>0);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM sessions WHERE user_id=?').bind(newThirdUser.id).first()).n,0);
  const events=await expect(await send(aa,'/api/v1/admin/private-events','GET',undefined,a2),200);
  assert.equal(events.items.find(x=>x.id===oldUserEvent.id)?.username,'admin.third');
  assert.equal(events.items.find(x=>x.id===oldCashEvent.id)?.username,'admin.third');

  const extraCash=await expect(await send(aa,login,'POST',{username:'cashier.second',password:'Q'}),200);
  const cashOriginal=await db.prepare("SELECT id,password_hash FROM cashiers WHERE login_name='cashier.second'").first();
  const newMember=await expect(await send(aa,accounts,'POST',{username:'cashier.second',role:'member',action:'edit'},a2),200);
  assert.notEqual(newMember.id,cashOriginal.id);
  assert.equal((await db.prepare("SELECT password_hash FROM users WHERE username='cashier.second'").first()).password_hash,cashOriginal.password_hash);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(extraCash.token)),401);
  const cashBack=await expect(await send(aa,accounts,'POST',{username:'cashier.second',role:'cashier',action:'edit'},a2),200);
  assert.equal(cashBack.id,cashOriginal.id);
  const extraCashAgain=await expect(await send(aa,login,'POST',{username:'cashier.second',password:'Q'}),200);
  await expect(await send(aa,accounts,'POST',{username:'cashier.second',action:'delete'},a2),200);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(extraCashAgain.token)),401);
  await expect(await send(aa,login,'POST',{username:'cashier.second',password:'Q'}),401);
  const cashierFresh=await expect(await send(aa,accounts,'POST',{username:'cashier.second',role:'cashier',password:'R',action:'create'},a2),200);
  assert.notEqual(cashierFresh.id,cashOriginal.id);
  const cashierFreshLogin=await expect(await send(aa,login,'POST',{username:'cashier.second',password:'R'}),200);assert.equal(cashierFreshLogin.staff.id,cashierFresh.id);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,web(extraCashAgain.token)),401);

  const customPlayer=JSON.stringify({kind:'password',username:'guest.custom',password:'G',pcId:d.pcId,hwid:reg.hwid});
  const customSession=await expect(await send(da,playerPath,'POST',customPlayer,signed('POST',playerPath,customPlayer)),200);
  assert.equal(customSession.user.username,'guest.custom');
  // Production private-club edition only authorizes the per-PC download policy.
  // Existing individual request rows/events remain historic, never become capabilities.
  const pendingId=randomUUID(),approvedId=randomUUID(),eventId=randomUUID(),approvedEventId=randomUUID(),requestPath='/api/v1/downloads/requests',adminRequestPath='/api/v1/admin/download-requests';
  const pcInfo=await db.prepare('SELECT number,machine_name,credentials_version FROM devices WHERE id=?').bind(d.pcId).first();
  const userInfo=await db.prepare('SELECT auth_version FROM users WHERE id=?').bind(customSession.user.id).first();
  const historicalAt=new Date().toISOString(),historicalExpiry=new Date(Date.now()+120000).toISOString(),fp='b'.repeat(64);
  for(const [id,st] of [[pendingId,'pending'],[approvedId,'approved']])await db.prepare('INSERT INTO download_requests(id,pc_id,pc_name,pc_number,user_id,username,session_id,login_token_hash,connection_epoch,credential_version,auth_version,fingerprint,file_name,extension,domain,status,created_at,expires_at,decided_at,decision_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(id,d.pcId,pcInfo.machine_name,pcInfo.number,customSession.user.id,customSession.user.username,customSession.session.id,sha(customSession.accessToken),'historic-epoch',pcInfo.credentials_version,userInfo.auth_version,fp,'historic.txt','txt','example.com',st,historicalAt,historicalExpiry,st==='approved'?historicalAt:null,st==='approved'?'admin':null).run();
  await db.prepare("INSERT INTO download_request_events(id,request_id,at,action,actor_kind,actor_id) VALUES(?,?,?,'pending','player',?)").bind(eventId,pendingId,historicalAt,customSession.user.id).run();
  await db.prepare("INSERT INTO download_request_events(id,request_id,at,action,actor_kind,actor_id) VALUES(?,?,?,'approved','admin',?)").bind(approvedEventId,approvedId,historicalAt,admin.staff.id).run();
  const individualSnapshot=async()=>[(await db.prepare('SELECT * FROM download_requests ORDER BY id').all()).results,(await db.prepare('SELECT * FROM download_request_events ORDER BY id').all()).results];
  const beforeIndividual=await individualSnapshot();
  const oldCall=async(path,method='GET',input)=>{const raw=input===undefined?'':JSON.stringify(input);return send(da,path,method,input===undefined?undefined:raw,{...signed(method,path,raw),'X-User-Token':customSession.accessToken});};
  const deniedIndividual=async(response)=>{const error=await expect(await response,403);assert.equal(error.error.details.reason,'individualDownloadsDisabled');};
  await deniedIndividual(oldCall(requestPath,'POST',{requestId:randomUUID(),sessionId:customSession.session.id,fingerprint:fp,fileName:'new.txt',sizeBytes:42,domain:'example.com'}));
  await deniedIndividual(oldCall(requestPath+'/'+approvedId));
  await deniedIndividual(oldCall(requestPath+'/'+pendingId+'/local-approve','POST',{username:'admin',password}));
  await deniedIndividual(oldCall(requestPath+'/'+approvedId+'/consume','POST',{fingerprint:fp}));
  await deniedIndividual(oldCall(requestPath+'/'+pendingId+'/cancel','POST',{}));
  await expect(await oldCall(requestPath+'/'+approvedId+'/result','POST',{status:'completed',bytes:42}),409);
  assert.deepEqual(await expect(await send(aa,adminRequestPath,'GET',undefined,a2),200),{items:[]});
  assert.deepEqual(await expect(await send(aa,adminRequestPath,'GET',undefined,web(pureCashLogin.token)),200),{items:[]});
  await deniedIndividual(send(aa,adminRequestPath+'/'+pendingId+'/approve','POST',{},a2));
  await deniedIndividual(send(aa,adminRequestPath+'/'+pendingId+'/deny','POST',{},web(pureCashLogin.token)));
  assert.deepEqual(await individualSnapshot(),beforeIndividual);
  const historicJournal=await expect(await send(aa,'/api/v1/admin/private-events','GET',undefined,a2),200);
  assert.equal(historicJournal.items.find(x=>x.id===eventId)?.action,'download:pending');
  assert.equal(historicJournal.items.find(x=>x.id===approvedEventId)?.action,'download:approved');
  // Both authorised web policy toggles and locally authenticated admin controls still work.
  const remoteBlocked=await expect(await send(aa,policyPath,'PATCH',{allowGuestDownloads:false},a2),200);assert.equal(remoteBlocked.allowGuestDownloads,false);
  const cashierAllowed=await expect(await send(aa,policyPath,'PATCH',{allowGuestDownloads:true},web(pureCashLogin.token)),200);assert.equal(cashierAllowed.allowGuestDownloads,true);
  const localPolicy='/api/v1/agents/'+d.pcId+'/download-policy';
  await expect(await oldCall(localPolicy,'PATCH',{allowGuestDownloads:false}),403);
  const localBlocked=await expect(await oldCall(localPolicy,'PATCH',{allowGuestDownloads:false,username:'admin',password}),200);assert.equal(localBlocked.allowGuestDownloads,false);
  const configPath='/api/v1/agents/'+d.pcId+'/config';
  const blockedConfig=await expect(await send(da,configPath,'GET',undefined,signed('GET',configPath,'')),200);
  assert.equal(blockedConfig.games.browser.allowGuestDownloads,false);
  const localAllowed=await expect(await oldCall(localPolicy,'PATCH',{allowGuestDownloads:true,username:'admin',password}),200);assert.equal(localAllowed.allowGuestDownloads,true);
  const allowedConfig=await expect(await send(da,configPath,'GET',undefined,signed('GET',configPath,'')),200);
  assert.equal(allowedConfig.games.browser.allowGuestDownloads,true);
  assert.deepEqual(await individualSnapshot(),beforeIndividual);

  const prefsPath='/api/v1/users/'+customSession.user.id+'/prefs',prefsBody=JSON.stringify({volume:19});
  const oldPrefs=await expect(await send(da,prefsPath,'PUT',prefsBody,{...signed('PUT',prefsPath,prefsBody),'X-User-Token':customSession.accessToken}),200);assert.equal(oldPrefs.volume,19);

  const logoutPath='/api/v1/auth/logout',logoutBody=JSON.stringify({reason:'user'});
  await expect(await send(da,logoutPath,'POST',logoutBody,{...signed('POST',logoutPath,logoutBody),'X-User-Token':customSession.accessToken}),204);
  await expect(await send(aa,accounts,'POST',{username:'guest.custom',action:'delete'},a2),200);
  await expect(await send(da,playerPath,'POST',customPlayer,signed('POST',playerPath,customPlayer)),401);
  const newGuest=await expect(await send(aa,accounts,'POST',{username:'guest.custom',role:'member',password:'H',action:'create'},a2),200);
  assert.notEqual(newGuest.id,customSession.user.id);
  const freshGuestBody=JSON.stringify({kind:'password',username:'guest.custom',password:'H',pcId:d.pcId,hwid:reg.hwid});
  const freshGuest=await expect(await send(da,playerPath,'POST',freshGuestBody,signed('POST',playerPath,freshGuestBody)),200);
  assert.equal(freshGuest.user.id,newGuest.id);assert.notEqual(freshGuest.session.id,customSession.session.id);
  const newPrefsPath='/api/v1/users/'+freshGuest.user.id+'/prefs';
  assert.deepEqual(await expect(await send(da,newPrefsPath,'GET',undefined,{...signed('GET',newPrefsPath,''),'X-User-Token':freshGuest.accessToken}),200),{});
  await expect(await send(da,prefsPath,'GET',undefined,{...signed('GET',prefsPath,''),'X-User-Token':customSession.accessToken}),401);
  assert.equal(JSON.parse((await db.prepare('SELECT prefs_json FROM player_prefs WHERE user_id=?').bind(customSession.user.id).first()).prefs_json).volume,19);

  await expect(await send(da,logoutPath,'POST',logoutBody,{...signed('POST',logoutPath,logoutBody),'X-User-Token':freshGuest.accessToken}),204);

  const oneCharPlayer=JSON.stringify({kind:'password',username:'ez1',password:'E',pcId:d.pcId,hwid:reg.hwid});
  await expect(await send(da,playerPath,'POST',oneCharPlayer,signed('POST',playerPath,oneCharPlayer)),200);
  await expect(await send(aa,accounts,'POST',{username:'admin',role:'admin',password:'',action:'edit'},a),400);
  await expect(await send(aa,accounts,'POST',{username:'admin',role:'admin',password:'B',action:'edit'},a),200);
  await expect(await send(aa,'/api/v1/admin/me','GET',undefined,a),401);
  await expect(await send(aa,login,'POST',{username:'admin',password:'B'}),200);
  assert.equal((await db.prepare('SELECT count(*) n FROM users').first()).n,13);
 }finally{await mf.dispose();}
});