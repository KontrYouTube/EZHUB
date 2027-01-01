import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { createHash, generateKeyPairSync, pbkdf2Sync, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { resolve, extname } from 'node:path';
const key = 'EZHUB-SANDBOX-ONLY-registration-42';
const passwordHash = p => { const salt=randomBytes(16); return 'pbkdf2$210000$'+salt.toString('base64')+'$'+pbkdf2Sync(p,salt,210000,32,'sha256').toString('base64'); };
const apiPort=Number(process.env.EZHUB_TEST_API_PORT??8787),uiPort=Number(process.env.EZHUB_TEST_UI_PORT??8788);
if(!Number.isInteger(apiPort)||!Number.isInteger(uiPort)||apiPort<1024||uiPort<1024||apiPort>65535||uiPort>65535||apiPort===uiPort)throw new Error('Invalid test ports');
const apiOrigin='http://127.0.0.1:'+apiPort,adminOrigin='http://127.0.0.1:'+uiPort;
const stateDir=resolve(process.env.EZHUB_TEST_STATE_DIR??'.sandbox-state');
mkdirSync(stateDir,{recursive:true});
const identityPath=resolve(stateDir,'identity.json');
let identity;
if(existsSync(identityPath)){
 identity=JSON.parse(readFileSync(identityPath,'utf8'));
 if(identity.version!==1 || !identity.clubId || !identity.databaseId || !identity.privateKey || !identity.publicKey)throw new Error('Invalid local test identity');
}else{
 const keys=generateKeyPairSync('rsa',{modulusLength:3072,privateKeyEncoding:{type:'pkcs8',format:'pem'},publicKeyEncoding:{type:'spki',format:'pem'}});
 identity={version:1,clubId:randomUUID(),databaseId:randomUUID(),...keys};
 writeFileSync(identityPath,JSON.stringify(identity),{flag:'wx',mode:0o600});
}
// Local-only publisher fixture and local KV; never use real production keys or bindings.
const releaseFixturePath=resolve(stateDir,'release-publisher.json');
let releaseFixture;
if(existsSync(releaseFixturePath)) releaseFixture=JSON.parse(readFileSync(releaseFixturePath,'utf8'));
else {
 const testKey=generateKeyPairSync('rsa',{modulusLength:3072,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
 releaseFixture={kvId:randomUUID(),...testKey};
 writeFileSync(releaseFixturePath,JSON.stringify(releaseFixture),{flag:'wx',mode:0o600});
}
if(!releaseFixture.kvId||!releaseFixture.publicKey)throw new Error('Invalid local update fixture');
rmSync('ready.txt',{force:true});
const compiled=await build({entryPoints:['src/index.ts'],bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
const shared={MODE:'local',DEVICE_HOST:'sandbox.invalid',ADMIN_HOST:'sandbox.invalid',ADMIN_ORIGIN:adminOrigin,CLUB_ID:identity.clubId,CLUB_KEY_HASH:createHash('sha256').update(key).digest('hex'),JWT_PRIVATE_KEY:identity.privateKey,JWT_PUBLIC_KEY:identity.publicKey,OWNER_PIN_HASH:passwordHash('Sandbox-Owner-42!'),UPDATE_PUBLIC_KEY:releaseFixture.publicKey,UPDATE_INSTALL_ENABLED:'0',UPDATE_RETENTION_ENABLED:'1'};
const common={script:compiled.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',d1Databases:{DB:identity.databaseId},kvNamespaces:{UPDATE_KV:releaseFixture.kvId}};
const m=new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:apiPort,resourcePersistencePath:resolve(stateDir,'resources'),workers:[
 {name:'gateway',modules:true,compatibilityDate:'2026-12-25',script:`export default {fetch(req, env){ const path=new URL(req.url).pathname;return (path.startsWith('/api/v1/admin/') ? env.ADMIN : env.DEVICE).fetch(req); }}`,serviceBindings:{ADMIN:'admin',DEVICE:'device'}},
 {...common,name:'device',bindings:{...shared,SURFACE:'device'},durableObjects:{HUB:{className:'DeviceHub',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',useSQLite:true}}},
 {...common,name:'admin',bindings:{...shared,SURFACE:'admin'},durableObjects:{HUB:{className:'DeviceHub',scriptName:'device',useSQLite:true},AUTH_CRYPTO:{className:'AuthCrypto',scriptName:'device',useSQLite:true}}}
]}));
await m.ready;
const db=await m.getD1Database('DB','device');
await db.prepare('CREATE TABLE IF NOT EXISTS sandbox_migrations (name TEXT PRIMARY KEY, sha256 TEXT NOT NULL)').run();
for(const f of readdirSync('migrations').filter(f=>f.endsWith('.sql')).sort()){
 const source=readFileSync('migrations/'+f,'utf8');
 const checksum=createHash('sha256').update(source).digest('hex');
 const prior=await db.prepare('SELECT sha256 FROM sandbox_migrations WHERE name=?').bind(f).first();
 if(prior){if(prior.sha256!==checksum)throw new Error('Existing sandbox migration changed: '+f+'; use a fresh test state directory or explicit migration');continue;}
 const stmts=source.split(/;\s*(?:\n|$)/).map(s=>s.trim()).filter(Boolean).map(s=>db.prepare(s));
 await db.batch([...stmts,db.prepare('INSERT INTO sandbox_migrations(name,sha256) VALUES(?,?)').bind(f,checksum)]);
}
const firstRun=(await db.prepare('SELECT count(*) AS n FROM users').first()).n===0;
if(firstRun){
 for(const [name,role,password] of [['admin','admin','admin'], ...Array.from({length:5},(_,i)=>['ez'+(i+1),'member',i===0?'ez11':'Sandbox-Player-'+(i+1)+'!'])]){
  await db.prepare('INSERT INTO users(id,username,role,password_hash,display_name) VALUES(?,?,?,?,?)').bind(randomUUID(),name,role,passwordHash(password),name).run();
 }
 await db.prepare("UPDATE club_settings SET branding_json=? WHERE id=1").bind(JSON.stringify({clubName:'EZHUB SANDBOX - TEST',theme:'default'})).run();
}
const staticRoot=resolve(process.env.EZHUB_TEST_UI_ROOT??'../admin-ui');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.svg':'image/svg+xml'};
const panel=createServer((req,res)=>{
 try {const url=new URL(req.url,adminOrigin);const filepath=resolve(staticRoot,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
 if(!filepath.startsWith(staticRoot+'\\')||!statSync(filepath).isFile()||filepath.endsWith('platform.html')){res.writeHead(404).end();return}
 res.writeHead(200,{'Content-Type':mime[extname(filepath)]??'application/octet-stream','Cache-Control':'no-store'});res.end(readFileSync(filepath));
 }catch{res.writeHead(404).end()}
});
await new Promise((ok,fail)=>panel.listen(uiPort,'127.0.0.1',ok).on('error',fail));
const health=await fetch(apiOrigin+'/health');if(!health.ok)throw new Error('Device health failed '+health.status);
if(firstRun || process.env.EZHUB_LAB_VERIFY === '1'){
 const login=await fetch(apiOrigin+'/api/v1/admin/private-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'admin'})});
 if(!login.ok)throw new Error('Admin fixture login failed '+login.status);
 const token=(await login.json()).token;
 const accounts=await fetch(apiOrigin+'/api/v1/admin/private-accounts',{headers:{Authorization:'Bearer '+token}});
 if(!accounts.ok||(await accounts.json()).items.length<6)throw new Error('Account check failed');
 const updates=await fetch(apiOrigin+'/api/v1/admin/update-releases',{headers:{Authorization:'Bearer '+token}});
 if(!updates.ok)throw new Error('Local update API check failed '+updates.status);
 const updateState=await updates.json();if(updateState.enabled!==true||updateState.canApply!==false)throw new Error('Unsafe test update configuration');
 console.log('LOCAL_UPDATES_OK: signed staging enabled, automatic apply disabled.');
}
const uiCheck=await fetch(adminOrigin+'/');
if(uiCheck.status!==200||!(await uiCheck.text()).includes('id="root"'))throw new Error('Admin UI smoke check failed');
const anonymous=await fetch(apiOrigin+'/api/v1/admin/private-accounts');
if(anonymous.status!==401 && anonymous.status!==403)throw new Error('Anonymous account access unexpectedly returned '+anonymous.status);
console.log('SMOKE_OK: admin UI 200, anonymous account request denied.' + ((firstRun || process.env.EZHUB_LAB_VERIFY === '1') ? ' Local admin login and account listing OK.' : ''));
console.log('SANDBOX_READY: actual Worker, persisted local D1, admin UI.');
writeFileSync('ready.txt','SANDBOX_READY\n');
process.on('SIGINT', async()=>{ panel.close(); await m.dispose(); process.exit(0); });
