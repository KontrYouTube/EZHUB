import {test} from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/club.ts',import.meta.url))],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'isolated-dependencies',setup(b){
 b.onResolve({filter:/^\.\/(auth|device)$/},a=>({path:a.path,namespace:'test-only'}));
 b.onLoad({filter:/.*/,namespace:'test-only'},a=>({contents:a.path==='./auth'?`
 export async function requireDevice(req,env){if(req.headers.get('x-fixture-device')!=='yes')throw new Error('fixture unauthorized');return env.device}
 export async function requirePlayer(req,env){if(req.headers.get('x-fixture-player')!=='yes')throw new Error('fixture unauthorized');return env.player}
 export async function requireAdmin(req,env){if(req.headers.get('x-fixture-admin')!=='yes')throw new Error('fixture unauthorized');return env.admin}
 export const requireOperator=requireAdmin;
 export async function sha256(value){return value;}
 export async function verifyPrivateAdmin(){throw new Error('local credential verification tested in auth-integration')}
 `:`export async function sendAdminCommand(env,d,kind,text){env.commands.push({device:d.id,kind,text});return {ack:{ok:false,error:{code:'timeout',message:'No acknowledgement'}}}}`,loader:'js'}));
}}]});
const {sessionDto,userDto,mergePrivatePolicy,handleClub,buildConfig,buildPolicies,recordTelemetryCall}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
test('private session never bills or has a time limit',()=>{
 const result=sessionDto({id:'s',pc_id:'p',user_id:'u',started_at:new Date().toISOString(),ended_at:null,end_reason:null});
 assert.equal(result.secondsLeft,-1);
 assert.equal(result.endsAt,null);
 assert.equal(result.cost.amount,0);
 assert.equal(result.isPrepaid,false);
 assert.equal(result.privateClub,true);
});
test('private user response never leaks auth secrets',()=>{
 const result=userDto({id:'u',username:'ez1',display_name:'ez1',role:'member',created_at:new Date().toISOString(),password_hash:'secret'});
 assert.equal(result.balance.amount,0);
 assert.equal('password_hash' in result,false);
});
test('policy cannot reintroduce automatic shutdown or timers',()=>{
 const old={version:1,power:{idleShutdownMin:null,scheduledShutdown:null},kiosk:{idleTimeoutSec:0},processAllowlist:{mode:'deny',patterns:[]},usb:{allowStorage:false}};
 assert.throws(()=>mergePrivatePolicy(old,{...old,power:{idleShutdownMin:15,scheduledShutdown:null}}),/policy/i);
 assert.deepEqual(mergePrivatePolicy(old,{...old,usb:{allowStorage:true}}).usb,{allowStorage:true});
});
function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort()){
 const path=new URL('../migrations/'+name,import.meta.url);
 if(fs.existsSync(path))sqlite.exec(fs.readFileSync(path,'utf8'));
 }
 if(!sqlite.prepare("SELECT name FROM sqlite_master WHERE name='device_state'").get())sqlite.exec('CREATE TABLE device_state(pc_id TEXT PRIMARY KEY,status TEXT,last_heartbeat_at TEXT,last_metrics_json TEXT,readiness_json TEXT)');
 const t=new Date().toISOString();
 const d=(id,num)=>sqlite.prepare('INSERT INTO devices(id,hwid,machine_name,number,approved,last_seen_at) VALUES(?,?,?,?,?,?)').run(id,'hw'+id,'dev'+id,num,1,t);
 d('pc1',1);d('pc2',2);
 for(const [id,name,role] of [['p','ez1','member'],['a','admin','admin']])sqlite.prepare('INSERT INTO users(id,username,display_name,role) VALUES(?,?,?,?)').run(id,name,name,role);
 sqlite.prepare('INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES(?,?,?,?)').run('sess','pc1','p',t);
 const db={prepare(sql){let params=[];const execute=()=>{const st=sqlite.prepare(sql);if(st.columns().length)return {results:st.all(...params),meta:{changes:0}};return {results:[],meta:{changes:Number(st.run(...params).changes)}}};return {bind(...v){params=v;return this},first:async()=>execute().results[0]??null,all:async()=>execute(),run:async()=>execute(),execute}
 },async batch(st){sqlite.exec('BEGIN');try{const result=st.map(s=>s.execute());sqlite.exec('COMMIT');return result}catch(e){sqlite.exec('ROLLBACK');throw e}}};
 const env={DB:db,device:sqlite.prepare("SELECT * FROM devices WHERE id='pc1'").get(),player:{...sqlite.prepare("SELECT * FROM users WHERE id='p'").get(),session_id:'sess'},admin:sqlite.prepare("SELECT * FROM users WHERE id='a'").get(),commands:[]};
 const request=(path,method='GET',body,auth='player')=>new Request('http://localhost/api/v1'+path,{method,headers:{'x-fixture-device':'yes',['x-fixture-'+auth]:'yes','content-type':'application/json',...(auth==='player'?{'X-User-Token':'fixture'}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {env,request,sqlite,t};
}
test('session ownership, no idle logout, and explicit log out persisted',async()=>{
 const {env,request,sqlite}=fixture();
 await assert.rejects(handleClub(request('/sessions/current?pcId=pc2'),env),e=>e.status===403);
 await assert.rejects(handleClub(request('/sessions/sess/end','POST',{reason:'idle'}),env),e=>e.status===403);
 assert.equal((await (await handleClub(request('/sessions/current?pcId=pc1'),env)).json()).secondsLeft,-1);
 const result=await (await handleClub(request('/sessions/sess/end','POST',{reason:'user'}),env)).json();
 assert.equal(result.charged.amount,0); assert.equal(result.session.state,'ended');
 assert.equal(sqlite.prepare("SELECT end_reason FROM sessions WHERE id='sess'").get().end_reason,'user');
});
test('call direct and telemetry duplicate persist once; other-admin routes restricted; remote command uses ACK',async()=>{
 const {env,request,sqlite,t}=fixture();
 const body={pcId:'pc1',userId:'p',at:t,category:'help'};
 const first=await (await handleClub(request('/support/call-admin','POST',body),env)).json();
 await recordTelemetryCall(env,env.device,{kind:'callAdmin',data:body});
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM admin_calls').get().n,1);
 await assert.rejects(handleClub(request('/admin/overview'),env),/unauthorized/);
 const overview=await (await handleClub(request('/admin/overview','GET',undefined,'admin'),env)).json();
 assert.equal(overview.calls[0].id,first.ticketId);assert.equal(overview.calls[0].pcName,'EZ1');assert.equal(overview.calls[0].user.id,'p');
 const ack=await(await handleClub(request('/admin/pcs/pc1/command','POST',{kind:'message',text:'test'},'admin'),env)).json();
 assert.equal(ack.ack.ok,false);assert.equal(ack.ack.error.code,'timeout');
 await assert.rejects(handleClub(request('/admin/pcs/pc1/command','POST',{kind:'exec',text:'whoami'},'admin'),env),e=>e.status===400);
 assert.equal(env.commands.length,1);
});
test('configuration disables times and survives an offline PC; user preferences persisted and isolated',async()=>{
 const {env,request}=fixture();
 const configuration=await buildConfig(env.device,env);
 assert.equal(configuration.session.privateClub,true);assert.equal(configuration.shell.idle.timeoutSec,0);
 const policy=await buildPolicies(env.device,env);
 assert.equal(policy.power.idleShutdownMin,null);assert.equal(policy.kiosk.idleTimeoutSec,0);
 await assert.rejects(handleClub(request('/users/a/prefs'),env),e=>e.status===403);
 await handleClub(request('/users/p/prefs','PUT',{volume:20}),env);
 assert.equal((await(await handleClub(request('/users/p/prefs'),env)).json()).volume,20);
});
test('home-only catalogue persists selected vetted launcher IDs and matching deny policy',async()=>{
 const {env,request}=fixture();env.MODE='local';
 const call=(path,method='GET',body,auth='admin')=>handleClub(request(path,method,body,auth),env);
 await assert.rejects(call('/admin/private-apps','GET',undefined,'player'),/unauthorized/);
 let catalog=await (await call('/admin/private-apps')).json();
 assert.equal(catalog.items.filter(x=>x.enabled).length,4);
 const extra=['Discord','FACEIT','FACEIT Anti-Cheat','TLauncher','CS 1.6 GoldClient'];
 assert.equal(catalog.items.length,13);
 for(const title of extra){const preset=catalog.items.find(x=>x.title===title);assert.ok(preset);assert.equal(preset.enabled,false);}
 const faceit=catalog.items.find(x=>x.title==='FACEIT');
 catalog=await (await call('/admin/private-apps','PUT',{id:faceit.id,enabled:false,version:catalog.version})).json();
 assert.ok((await buildPolicies(env.device,env)).processAllowlist.patterns.includes('faceit-launcher.exe'));
 catalog=await (await call('/admin/private-apps','PUT',{id:faceit.id,enabled:true,version:catalog.version})).json();
 assert.ok(!(await buildPolicies(env.device,env)).processAllowlist.patterns.includes('faceit-launcher.exe'));
 for(const title of extra.filter(t=>t!=='FACEIT')){const preset=catalog.items.find(x=>x.title===title);catalog=await(await call('/admin/private-apps','PUT',{id:preset.id,enabled:true,version:catalog.version})).json();}
 assert.equal(catalog.items.filter(x=>x.enabled).length,9);
 const epic=catalog.items.find(x=>x.title==='Epic Games Launcher');
 const chrome=catalog.items.find(x=>x.title==='Google Chrome');
 await assert.rejects(call('/admin/private-apps','PUT',{id:epic.id,enabled:true,version:catalog.version,exePath:'cmd.exe'}),e=>e.status===400);
 await assert.rejects(call('/admin/private-apps','PUT',{id:'cmd.exe',enabled:true,version:catalog.version}),e=>e.status===400);
 catalog=await (await call('/admin/private-apps','PUT',{id:epic.id,enabled:true,version:catalog.version})).json();
 const prev=catalog.version;
 catalog=await (await call('/admin/private-apps','PUT',{id:chrome.id,enabled:false,version:prev})).json();
 await assert.rejects(call('/admin/private-apps','PUT',{id:chrome.id,enabled:true,version:prev}),e=>e.status===409);
 const response=await call('/apps','GET',undefined,'player');assert.equal(response.status,200);
 const apps=(await response.json()).items;
 assert.equal(apps.find(x=>x.id===epic.id).allowed,true);
 assert.equal(apps.find(x=>x.id===chrome.id).allowed,false);
 assert.ok(apps.every(x=>x.exePath===''));
 const policy=await buildPolicies(env.device,env);
 assert.ok(policy.processAllowlist.patterns.includes('chrome.exe'));assert.ok(policy.processAllowlist.patterns.includes('cmd.exe'));
 env.MODE='production';assert.equal(await call('/admin/private-apps'),null);
 assert.deepEqual((await(await call('/apps','GET',undefined,'player')).json()).items,[]);
});
test('home-only Windows controls restore specific guest UI without changing UAC, timers, shell executable or process security',async()=>{
 const {env,request}=fixture();env.MODE='local';
 const call=(method='GET',body)=>handleClub(request('/admin/policy',method,body,'admin'),env);
 const original=(await(await call()).json()).policy;
 const desired={...original,explorer:{...original.explorer,disableTaskManager:false,disableSettings:false,blockedKeyCombos:[]},usb:{...original.usb,allowStorage:true},kiosk:{...original.kiosk,allowVirtualKeyboard:true}};
 const result=(await(await call('PUT',desired)).json()).policy;
 assert.equal(result.explorer.disableTaskManager,false);assert.equal(result.usb.allowStorage,true);
 assert.ok(!result.processAllowlist.patterns.includes('taskmgr.exe'));assert.ok(result.processAllowlist.patterns.includes('cmd.exe'));
 await assert.rejects(call('PUT',{...result,processAllowlist:{mode:'deny',patterns:[]}}),e=>e.status===400);
 await assert.rejects(call('PUT',{...result,explorer:{...result.explorer,blockedKeyCombos:['Win+Fake']}}),e=>e.status===400);
 await assert.rejects(call('PUT',{...result,shellReplacement:{...result.shellReplacement,shellExe:'cmd.exe'}}),e=>e.status===400);
 await assert.rejects(call('PUT',{...result,power:{...result.power,idleShutdownMin:5}}),e=>e.status===400);
 env.MODE='production';await assert.rejects(call('PUT',{...result,explorer:{...result.explorer,hideTaskbar:false}}),e=>e.status===400);
});
test('home per-PC download policy is separately persisted, authenticated and excluded from production',async()=>{
 const {env,request,sqlite}=fixture();env.MODE='local';
 const call=(path,method='GET',body,auth='admin')=>handleClub(request(path,method,body,auth),env);
 const p1='/admin/pcs/pc1/download-policy',p2='/admin/pcs/pc2/download-policy',local='/agents/pc1/download-policy';
 const pc2=sqlite.prepare("SELECT * FROM devices WHERE id='pc2'").get();
 assert.equal((await buildConfig(env.device,env)).games.browser.allowGuestDownloads,false);
 assert.equal((await (await call(p1)).json()).allowGuestDownloads,false);
 await assert.rejects(call(p1,'PATCH',{allowGuestDownloads:true},'player'),/unauthorized/);
 await assert.rejects(call(p1,'PATCH',{allowGuestDownloads:'true'}),e=>e.status===400);
 await assert.rejects(call(local,'PATCH',{allowGuestDownloads:true},'player'),e=>e.status===403);
 const response=await (await call(p1,'PATCH',{allowGuestDownloads:true})).json();
 assert.equal(response.allowGuestDownloads,true);
 assert.equal((await buildConfig(env.device,env)).games.browser.allowGuestDownloads,true);
 assert.equal((await buildConfig(env.device,env)).version,response.configVersion);
 assert.equal((await buildConfig(pc2,env)).games.browser.allowGuestDownloads,false);
 assert.equal((await (await call(p2)).json()).allowGuestDownloads,false);
 sqlite.prepare("UPDATE devices SET approved=0 WHERE id='pc2'").run();
 await assert.rejects(call(p2,'PATCH',{allowGuestDownloads:true}),e=>e.status===404);
 env.player.role='admin';
 await assert.rejects(call('/agents/pc2/download-policy','PATCH',{allowGuestDownloads:true},'player'),e=>e.status===403);
 const off=await (await call(local,'PATCH',{allowGuestDownloads:false},'player')).json();
 assert.equal(off.allowGuestDownloads,false);assert.ok(off.configVersion>response.configVersion);
 assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM club_events WHERE kind LIKE 'pcDownloads%'").get().n,2);
 env.MODE='production';
 assert.equal((await buildConfig(env.device,env)).games.browser.allowGuestDownloads,undefined);
 assert.equal(await call(p1),null);assert.equal(await call(local,'PATCH',{allowGuestDownloads:true},'player'),null);
});

test('home customization saves and supplies complete noncommercial device look',async()=>{
 const {env,request,sqlite}=fixture();env.MODE='local';
 const call=(method='GET',body,auth='admin')=>handleClub(request('/admin/club',method,body,auth),env);
 await assert.rejects(call('GET',undefined,'player'),/unauthorized/);
 const get=await(await call()).json();assert.equal(get.homeCustomization,true);assert.equal(get.branding.accent,'#9ADFFF');
 const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a73sAAAAASUVORK5CYII=';
 const branded={...get.branding,clubName:'Home Test',accent:'#fab123',theme:'neon',font:'mono',tint:'#111111',logoUrl:image,wallpaperUrl:'https://example.com/example.jpg',pcLabel:{format:'number',large:true,lock:true,idle:false,topBar:true},lock:{logo:{show:true,size:'l',position:'center'},title:{ru:'Добро пожаловать'},dim:50,blur:true},idle:{prices:false,logo:{position:'bottomLeft'},clock:false}};
 const saved=(await(await call('PATCH',{branding:branded})).json()).branding;
 assert.equal(saved.accent,'#FAB123');assert.equal(saved.lock.title.ru,'Добро пожаловать');
 const config=await buildConfig(env.device,env);
 assert.equal(config.shell.theme,'neon');assert.equal(config.shell.club.logoUrl,image);assert.equal(config.shell.club.look.font,'mono');
 assert.equal(config.shell.club.look.lock.wallpaperUrl,'https://example.com/example.jpg');assert.equal(config.shell.club.look.idle.prices,false);
 assert.equal(config.shell.club.look.lock.logo.position,'center');assert.equal(config.shell.club.pcLabel.format,'number');
 assert.equal(config.shell.features.shop,false);assert.equal(config.shell.features.topup,false);assert.equal(config.session.privateClub,true);
 for(const body of [{branding:{clubName:'bad',logoUrl:'javascript:alert(1)'}},{branding:{...branded,logoUrl:'data:image/svg+xml;base64,PHN2Zz4='}},{branding:{...branded,idle:{prices:true}}},{branding:{...branded,lock:{dim:81}}},{branding:{...branded,wallpaperUrl:'http://192.168.1.3/x'}},{features:{shop:true}}])await assert.rejects(call('PATCH',body),e=>e.status===400);
 assert.equal(JSON.parse(sqlite.prepare('SELECT branding_json FROM club_settings WHERE id=1').get().branding_json).clubName,'Home Test');
 env.MODE='production';const prod=(await(await call()).json());assert.equal(prod.homeCustomization,undefined);
 assert.equal((await buildConfig(env.device,env)).shell.club.look,undefined);
});
test('home permissions reset restores only safe guest controls without dropping prior catalog rules',async()=>{
 const {env,request}=fixture();env.MODE='local';
 const call=(method='GET',body)=>handleClub(request('/admin/policy',method,body,'admin'),env);
 const catalog=await(await handleClub(request('/admin/private-apps','GET',undefined,'admin'),env)).json();
 const chrome=catalog.items.find(a=>a.exe==='chrome.exe');
 await handleClub(request('/admin/private-apps','PUT',{id:chrome.id,enabled:false,version:catalog.version},'admin'),env);
 const original=(await(await call()).json()).policy;
 const desired={...original,explorer:{...original.explorer,disableTaskManager:false,disableSettings:false,blockedKeyCombos:[]},usb:{...original.usb,allowStorage:true},kiosk:{...original.kiosk,allowVirtualKeyboard:true}};
 await call('PUT',desired);
 const result=await(await call('DELETE')).json();
 assert.equal(result.custom,false);assert.equal(result.policy.explorer.disableTaskManager,true);assert.equal(result.policy.usb.allowStorage,false);
 assert.ok(result.policy.processAllowlist.patterns.includes('chrome.exe'));assert.ok(result.policy.processAllowlist.patterns.includes('cmd.exe'));
 assert.equal(result.policy.power.idleShutdownMin,null);
 env.MODE='production';await assert.rejects(call('DELETE'),e=>e.status===405);
});

test('private event journal sorts actual timestamp instants before applying its 200-row limit',async()=>{
 const {env,request,sqlite}=fixture();
 const add=sqlite.prepare('INSERT INTO club_events(id,kind,at) VALUES(?,?,?)');
 // Lexically later timestamps which actually represent earlier instants cannot displace the latest row.
 for(let i=0;i<205;i++)add.run('earlier-'+String(i).padStart(3,'0'),'pcCommand','2026-12-26T23:00:00+05:00');
 add.run('latest','pcCommand','2026-12-26 20:00:00');
 add.run('tied-b','pcCommand','2026-12-26T19:00:00Z');
 add.run('tied-a','pcCommand','2026-12-26 19:00:00');
 const r=await(await handleClub(request('/admin/private-events','GET',undefined,'admin'),env)).json();
 assert.equal(r.items.length,200);
 assert.deepEqual(r.items.slice(0,3).map(x=>x.id),['latest','tied-b','tied-a']);
});

test('maintenance is administrator-only, never changes seat registration or ends current session',async()=>{
 const {env,sqlite,t}=fixture();
 const token='maintenance-fixture-token';
 sqlite.prepare('INSERT INTO admin_tokens(token_hash,user_id,auth_version,created_at,last_used_at) VALUES(?,?,?,?,?)').run(token,env.admin.id,env.admin.auth_version,t,t);
 const req=enabled=>new Request('http://localhost/api/v1/admin/pcs/pc1/maintenance',{method:'PATCH',headers:{'x-fixture-admin':'yes',Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({enabled})});
 const saved=env.admin;
 env.admin={...saved,role:'cashier'};
 await assert.rejects(handleClub(req(true),env),e=>e.status===403);
 env.admin=saved;
 assert.deepEqual(await (await handleClub(req(true),env)).json(),{enabled:true});
 const device=sqlite.prepare('SELECT number,approved,maintenance FROM devices WHERE id=?').get('pc1');
 assert.equal(device.number,1);assert.equal(device.approved,1);assert.equal(device.maintenance,1);
 assert.equal(sqlite.prepare('SELECT ended_at FROM sessions WHERE id=?').get('sess').ended_at,null);
 assert.deepEqual(await (await handleClub(req(false),env)).json(),{enabled:false});
 assert.equal(sqlite.prepare('SELECT maintenance FROM devices WHERE id=?').get('pc1').maintenance,0);
});
