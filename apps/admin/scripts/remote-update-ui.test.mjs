import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(process.env.ADMIN_DIST_PATH||fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');const content=await readFile(target);res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(content);}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,...(process.env.PRIVATE_CHROMIUM?{args:['--headless=new'],ignoreDefaultArgs:['--headless=old']}: {})});
 // Deliberately synthetic fixture: no actual installer, signer private key, or live update endpoints.
 const msi=Buffer.concat([Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]),Buffer.from('fixture-only-not-an-installer')]);
 const hash=x=>createHash('sha256').update(x).digest('hex');
 const signature='A'.repeat(512);
 const manifest={schema:1,version:'1.0.43',component:'agent',channel:'stable',size:msi.length,sha256:hash(msi),packageSignature:signature,publishedAt:new Date(Date.now()-10000).toISOString(),expiresAt:new Date(Date.now()+900000).toISOString(),publisherKeyId:'b'.repeat(64),chunkSize:4194304,chunkSha256:[hash(msi)],releaseNotes:'Fixture'};
 const raw=Buffer.from(JSON.stringify(manifest)),releaseId=hash(raw);
 const draft={id:releaseId,version:manifest.version,size:manifest.size,sha256:manifest.sha256,releaseNotes:manifest.releaseNotes,publishedAt:manifest.publishedAt,expiresAt:manifest.expiresAt,status:'draft',chunkCount:1,uploadedChunks:[],targets:[]};
 const state={enabled:true,canApply:false,chunkSize:4194304,maxReleaseBytes:134217728,maxReleases:2,maxTotalBytes:268435456,items:[]};
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const cashier={id:'fixture-cashier',name:'cashier',role:'cashier',active:true};
 const pcs=[{id:'modern-pc',name:'EZ1',number:1,status:'busy',approved:true,agentVersion:'1.0.42',shellVersion:'1.0.42'},{id:'old-pc',name:'EZ2',number:2,status:'free',approved:true,agentVersion:'1.0.41',shellVersion:'1.0.41'}];
 let requests=0, staged=0, applied=0,canceled=0;
 function mock(page,staff){
   return page.route('**/api/v1/admin/**',async route=>{
     const req=route.request(),path=new URL(req.url()).pathname,m=req.method();
     const reply=json=>route.fulfill({json,status:200,headers:{'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}});
     if(path.endsWith('/private-bootstrap'))return reply({required:false});
     if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff,shift:null});
     if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
     if(path.endsWith('/overview'))return reply({seats:pcs.map(pc=>({pc,user:null})),calls:[],club:{free:1,total:2}});
     if(path.endsWith('/pcs'))return reply({items:pcs,zones:[]});
     if(path.includes('/update-releases')){
       requests++;assert.equal(staff.role,'admin','cashier must never query updates');
       if(path.endsWith('/update-releases')&&m==='GET')return reply(state);
       if(path.endsWith('/update-releases')&&m==='POST'){
          assert.deepEqual(req.postDataJSON(),{signedManifest:raw.toString('base64'),manifestSignature:signature});
          state.items=[draft];return reply({item:draft});
       }
       if(path.endsWith('/chunks/0')){
          assert.equal(req.headers()['content-type'],'application/octet-stream');assert.deepEqual(req.postDataBuffer(),msi);
          draft.uploadedChunks=[0];return reply({index:0,uploaded:true});
       }
       if(path.endsWith('/finalize')){
          assert.deepEqual(draft.uploadedChunks,[0]);draft.status='ready';return reply({item:draft});
       }
       if(path.endsWith('/targets')){
          assert.deepEqual(req.postDataJSON(),{pcIds:['modern-pc']});staged++;
          draft.targets=[{pcId:'modern-pc',number:1,state:'staged',applyAuthorized:false,updatedAt:new Date().toISOString(),installedAgentVersion:null,installedShellVersion:null,errorCode:null}];
          return reply({item:draft});
       }
       if(path.endsWith('/apply')){
          assert.deepEqual(req.postDataJSON(),{pcIds:['modern-pc']});applied++;draft.targets[0].state='waiting';draft.targets[0].applyAuthorized=true;return reply({item:draft});
       }
       if(path.endsWith('/cancel')){
          assert.deepEqual(req.postDataJSON(),{pcIds:['modern-pc']});canceled++;draft.targets[0].state='canceled';draft.targets[0].applyAuthorized=false;return reply({item:draft});
       }
       if(m==='DELETE'){draft.status='retired';return reply({item:draft});}
       throw Error('Unexpected fake update route');
     }
     if(path.endsWith('/download-requests')||path.endsWith('/private-accounts'))return reply({items:[]});
     return reply({});
   });
 }
 const page=await browser.newPage();
 await mock(page,admin);await page.goto(origin+'/#/updates');
 await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture-login');await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('heading',{name:'Обновления ClubShell',exact:true}).waitFor();
 await page.getByLabel('Подписанный манифест JSON').setInputFiles({name:'manifest.json',mimeType:'application/json',buffer:raw});
 await page.getByLabel('Файл подписи манифеста').setInputFiles({name:'manifest.sig',mimeType:'text/plain',buffer:Buffer.from(signature)});
 await page.getByLabel('Файл MSI').setInputFiles({name:'ClubShell.msi',mimeType:'application/x-msi',buffer:msi});
 await page.getByRole('button',{name:'Проверить и загрузить',exact:true}).click();
 await page.getByText('Проверен сервером',{exact:true}).waitFor();
 assert.equal(staged,0);assert.equal(applied,0);
 const old=page.getByLabel('Выбрать EZ2 для подготовки');assert(await old.isDisabled());
 await page.getByLabel('Выбрать EZ1 для подготовки').check();
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Подготовить выбранные ПК (1)',exact:true}).click();
 await page.getByText('Подготовлен',{exact:true}).waitFor();assert.equal(staged,1);assert.equal(applied,0);
 assert(await page.getByRole('button',{name:'Разрешить установку',exact:true}).isDisabled());
 await page.getByText('Установка заблокирована до проверки отката.',{exact:false}).waitFor();
 assert.equal(applied,0);
 state.canApply=true;
 await page.getByRole('button',{name:'Обновить статус',exact:true}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Разрешить установку'&&!b.disabled));
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Разрешить установку',exact:true}).click();
 await page.getByText('Установка разрешена',{exact:true}).waitFor();assert.equal(applied,1);
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Отменить',exact:true}).click();
 await page.getByText('Отменено',{exact:true}).waitFor();assert.equal(canceled,1);
 const prev=requests;
 const guest=await browser.newPage();await mock(guest,cashier);await guest.goto(origin+'/#/updates');
 await guest.getByLabel('Пароль администратора',{exact:true}).fill('fixture-login');await guest.getByRole('button',{name:'Войти',exact:true}).click();
 await guest.getByRole('button',{name:'Карта',exact:true}).waitFor();
 assert.equal(await guest.getByRole('heading',{name:'Обновления ClubShell',exact:true}).count(),0);assert.equal(requests,prev);
 console.log('PASS: signed-file upload fixture, no auto rollout, old-PC exclusion, explicit selected stage/apply/cancel and cashier hidden');
}finally{await browser?.close();server.close();}
