import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare,convertV4MiniflareOptions } from 'miniflare';
import { createHash,randomUUID } from 'node:crypto';
import { readdirSync,readFileSync } from 'node:fs';
const sha=s=>createHash('sha256').update(s).digest('hex');
const route='/api/v1/admin/update-plans';
test('admin-only shared update roadmap validates and persists changes in isolated D1', {timeout:120000},async()=>{
 const built=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
 const adminHost='admin.localhost',deviceHost='device.localhost',origin='https://'+adminHost;
 const shared={MODE:'production',FLEXIBLE_ACCOUNTS:'1',PRIVATE_FEATURES:'1',CASHIERS_ENABLED:'1',ADMIN_LOGIN_MODE:'application',DEVICE_HOST:deviceHost,ADMIN_HOST:adminHost,ADMIN_ORIGIN:origin,CLUB_ID:randomUUID(),CLUB_KEY_HASH:'fixture',JWT_PRIVATE_KEY:'fixture',JWT_PUBLIC_KEY:'fixture'};
 const common={script:built.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:randomUUID()}};
 const mf=new Miniflare(convertV4MiniflareOptions({workers:[
  {...common,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
  {...common,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}},
 ]}));
 try{
  const db=await mf.getD1Database('DB','device');
  const migrations=readdirSync('migrations-production').filter(x=>x.endsWith('.sql')&&!x.startsWith('0016_')&&!x.startsWith('0018_')).sort();
  const apply=async f=>await db.batch(readFileSync('migrations-production/'+f,'utf8').split(/;\s*(?:\n|$)/).map(x=>x.trim()).filter(Boolean).map(s=>db.prepare(s)));
  for(const f of migrations)await apply(f);
  const now=new Date().toISOString(),adminId=randomUUID(),secondId=randomUUID(),cashierId=randomUUID(),playerId=randomUUID();
  const adminToken='pa_remember_v1_'+randomUUID(),secondToken='pa_remember_v1_'+randomUUID(),cashierToken='pcash_remember_v1_'+randomUUID();
  await db.batch([
    db.prepare("INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)").bind(adminId,'admin','admin','Fixture'),
    db.prepare("INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)").bind(secondId,'admin.second','admin','Second'),
    db.prepare("INSERT INTO users(id,username,role,display_name) VALUES(?,?,?,?)").bind(playerId,'ez1','member','Player'),
    db.prepare("INSERT INTO cashiers(id,username,login_name,password_hash,display_name) VALUES(?,?,?,?,?)").bind(cashierId,'cashier.fixture','cashier.fixture','fixture','Cashier'),
    db.prepare("INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)").bind(sha(adminToken),adminId,1,now,now),
    db.prepare("INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)").bind(sha(secondToken),secondId,1,now,now),
    db.prepare("INSERT INTO cashier_tokens(token_hash,cashier_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)").bind(sha(cashierToken),cashierId,1,now,now)
  ]);
  const original=(await db.prepare('SELECT id,username,role FROM users ORDER BY username').all()).results;
  // Apply the actual additive migration when present. Before implementation the route is expected to fail with 404.
  const addition=readdirSync('migrations-production').find(x=>x.startsWith('0016_'));
  if(addition){await apply(addition);await apply(addition);}
  const assignment=readdirSync('migrations-production').find(x=>x.startsWith('0018_'));
  assert.ok(assignment);
  const legacy=[];
  for(const [i,status] of ['inProgress','planned','planned','planned','completed'].entries()){
   const id=randomUUID();legacy.push({id,status});
   await db.prepare('INSERT INTO update_plans(id,title,description,status,revision,created_at,updated_at,created_by,updated_by) VALUES(?,?,?,?,1,?,?,?,?)').bind(id,'Legacy '+i,'Keep this',status,new Date(Date.now()+i*1000).toISOString(),now,adminId,adminId).run();
  }
  await apply(assignment);
  const migrated=(await db.prepare('SELECT id,title,description,status,assignee,revision FROM update_plans ORDER BY created_at').all()).results;
  assert.deepEqual(migrated.map(x=>x.assignee),['anton','alfred','anton','alfred',null]);
  assert.deepEqual(migrated.map(x=>x.revision),[2,2,2,2,1]);
  assert.ok(migrated.every((x,i)=>x.id===legacy[i].id&&x.status===legacy[i].status&&x.description==='Keep this'));
  await db.prepare("DELETE FROM update_plans WHERE title LIKE 'Legacy %'").run();
  assert.deepEqual((await db.prepare('SELECT id,username,role FROM users ORDER BY username').all()).results,original);
  const a=await mf.getWorker('admin'),d=await mf.getWorker('device');
  const send=(method='GET',path=route,token=adminToken,body,worker=a,originOverride=origin)=>worker.fetch((worker===a?origin:'https://'+deviceHost)+path,{method,headers:{...(worker===a?{Origin:originOverride}:{}),...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'content-type':'application/json'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const expect=async(resp,status)=>{const raw=await resp.text();assert.equal(resp.status,status,raw.slice(0,350));return raw.startsWith('{')?JSON.parse(raw):null;};
  assert.deepEqual(await expect(await send(),200),{items:[],limit:1000});
  await expect(await send('GET',route,null),401);
  await expect(await send('GET',route,cashierToken),403);
  await expect(await send('GET',route,'player-token'),401);
  await expect(await send('GET',route,adminToken,undefined,d),404);
  const valid={title:'  Future feature  ',description:'  Details\n\u041F\u043B\u0430\u043D  ',status:'planned'};
  await expect(await send('POST',route,cashierToken,valid),403);
  await expect(await send('POST',route,adminToken,valid,a,'https://outside.invalid'),403);
  for(const bad of [null,[],{...valid,title:' '},{...valid,title:'a'.repeat(161)},{...valid,description:'a'.repeat(4001)},{...valid,status:'unknown'},{...valid,assignee:'unknown'},{...valid,assignee:123},{...valid,extra:true},{...valid,title:'\u0000hello'}])await expect(await send('POST',route,adminToken,bad),400);
  const first=(await expect(await send('POST',route,adminToken,valid),201)).item;
  assert.equal(first.title,'Future feature');assert.equal(first.description,'Details\n\u041F\u043B\u0430\u043D');assert.equal(first.status,'planned');assert.equal(first.assignee,'anton');
  assert.equal(first.revision,1);assert.ok(Number.isFinite(Date.parse(first.createdAt)));assert.equal(first.updatedAt,first.createdAt);
  const path=route+'/'+first.id;
  assert.equal((await expect(await send('GET',route,secondToken),200)).items[0].id,first.id);
  await expect(await send('PUT',path,cashierToken,{...valid,revision:1}),403);
  await expect(await send('PUT',path,adminToken,{...valid,revision:0}),400);
  await expect(await send('PUT',route+'/'+randomUUID(),adminToken,{...valid,revision:1}),404);
  let current=first;
  for(const status of ['inProgress','completed','rejected','postponed','planned']){
    const changed=(await expect(await send('PUT',path,secondToken,{title:'Edited',description:'New text',status,revision:current.revision}),200)).item;
    assert.equal(changed.status,status);assert.equal(changed.assignee,'anton');assert.equal(changed.revision,current.revision+1);assert.equal(changed.createdAt,first.createdAt);assert.ok(changed.updatedAt>=current.updatedAt);current=changed;
  }
  await expect(await send('PUT',path,adminToken,{...valid,revision:1}),409);
  await expect(await send('DELETE',path,adminToken),405);
  const second=(await expect(await send('POST',route,adminToken,{title:'Next',description:'',status:'planned'}),201)).item;
  assert.equal(second.assignee,'alfred');
  const items=(await expect(await send(),200)).items;
  assert.equal(items.length,2);assert.equal(items[0].id,second.id);assert.equal(items[1].title,'Edited');assert.equal(items[1].revision,current.revision);
  // Simultaneous automatic assignments balance active work; manual changes respect revisions.
  const more=await Promise.all(Array.from({length:8},(_,i)=>send('POST',route,adminToken,{title:'Concurrent '+i,description:'',status:'planned'}).then(r=>expect(r,201))));
  assert.equal(more.length,8);
  const active=(await expect(await send(),200)).items.filter(p=>p.status==='planned'||p.status==='inProgress');
  assert.equal(active.filter(p=>p.assignee==='anton').length,5);
  assert.equal(active.filter(p=>p.assignee==='alfred').length,5);
  const change=await expect(await send('PUT',route+'/'+second.id,adminToken,{title:second.title,description:second.description,status:second.status,assignee:'anton',revision:second.revision}),200);
  assert.equal(change.item.assignee,'anton');
  await expect(await send('PUT',route+'/'+second.id,adminToken,{title:second.title,description:second.description,status:second.status,assignee:'alfred',revision:second.revision}),409);
  const auto=(await expect(await send('POST',route,adminToken,{title:'Balance',description:'',status:'planned'}),201)).item;
  assert.equal(auto.assignee,'alfred');
  const explicit=(await expect(await send('POST',route,adminToken,{title:'Manual',description:'',status:'planned',assignee:'anton'}),201)).item;
  assert.equal(explicit.assignee,'anton');
  const historical=(await expect(await send('POST',route,adminToken,{title:'Historical',description:'',status:'completed'}),201)).item;
  assert.equal(historical.assignee,null);
  const reopened=(await expect(await send('PUT',route+'/'+historical.id,adminToken,{title:historical.title,description:'',status:'planned',revision:historical.revision}),200)).item;
  assert.equal(reopened.assignee,'alfred');
  await db.prepare('DELETE FROM admin_tokens WHERE token_hash=?').bind(sha(secondToken)).run();
  await expect(await send('PUT',path,secondToken,{...valid,revision:current.revision}),401);
  assert.equal((await expect(await send(),200)).items.find(p=>p.id===first.id).revision,current.revision);
 }finally{await mf.dispose();}
});
