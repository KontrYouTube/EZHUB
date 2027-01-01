import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(process.env.ADMIN_DIST_PATH||fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname;
 const target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');const content=await readFile(target);res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(content);}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,...(process.env.PRIVATE_CHROMIUM?{args:['--headless=new'],ignoreDefaultArgs:['--headless=old']}: {})});
 let counter=0, keyRequests=0, metadata=[
  {id:'failed-claim',number:4,status:'revoked',createdAt:new Date(Date.now()-1200000).toISOString(),expiresAt:new Date(Date.now()-300000).toISOString(),revokedAt:new Date(Date.now()-200000).toISOString(),consumedAt:new Date(Date.now()-1000000).toISOString(),pcId:'unapproved-fixture',completedAt:null,discardedAt:null},
  {id:'successful-claim',number:5,status:'completed',createdAt:new Date(Date.now()-1200000).toISOString(),expiresAt:new Date(Date.now()-300000).toISOString(),revokedAt:null,consumedAt:new Date(Date.now()-1000000).toISOString(),pcId:'approved-fixture',completedAt:new Date(Date.now()-100000).toISOString(),discardedAt:null},
 ];
 const fixtureSecret='fixture-enrollment-not-a-real-secret';
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const cashier={id:'fixture-cashier',name:'cashier',role:'cashier',active:true};
 const pc={id:'fixture-pc',name:'EZ1',number:1,status:'busy',approved:true};
 function mock(page,staff){
   return page.route('**/api/v1/admin/**',async route=>{
     const req=route.request(),path=new URL(req.url()).pathname,m=req.method();
     const reply=json=>route.fulfill({json,status:200,headers:{'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}});
     if(path.endsWith('/private-bootstrap'))return reply({required:false});
     if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff,shift:null});
     if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
     if(path.endsWith('/overview'))return reply({seats:[{pc,user:{displayName:'ez1'}}],calls:[],club:{free:0,total:1}});
     if(path.endsWith('/pcs'))return reply({items:[pc],zones:[]});
     if(path.includes('/enrollment-keys')){
       keyRequests++;
       assert.equal(staff.role,'admin','cashier must not request enrollment data');
       if(path.endsWith('/discard')){
          const id=path.split('/').at(-2),existing=metadata.find(i=>i.id===id);
          assert.equal(id,'failed-claim','completed registration must not be discarded');
          const item={...existing,status:'discarded',discardedAt:new Date().toISOString()};
          metadata=metadata.map(i=>i.id===id?item:i);return reply({item});
       }
       if(path.endsWith('/revoke')){
          const id=path.split('/').at(-2), existing=metadata.find(i=>i.id===id);
          const item={...existing,status:'revoked',revokedAt:new Date().toISOString()};
          metadata=metadata.map(i=>i.id===id?item:i);return reply({item});
       }
       if(m==='POST'){
          const {number}=req.postDataJSON();
          const item={id:'key-'+(++counter),number,status:'issued',createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+900000).toISOString(),revokedAt:null,consumedAt:null,completedAt:null,pcId:null};
          metadata=[item,...metadata];return reply({key:fixtureSecret+counter,item});
       }
       return reply({items:metadata});
     }
     if(path.endsWith('/download-requests')||path.endsWith('/private-accounts'))return reply({items:[]});
     return reply({});
   });
 }
 const page=await browser.newPage();
 await mock(page,admin);await page.goto(origin+'/#/enrollment');
 await page.getByLabel('Пароль администратора').fill('fixture-password');await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('heading',{name:'Ключи подключения',exact:true}).waitFor();
 const select=page.getByLabel('Место для ключа');
 await select.waitFor();
 await page.getByRole('option',{name:/EZ1 · подключён/}).waitFor({state:'attached'});
 assert(await page.getByRole('option',{name:/EZ1 · подключён/}).isDisabled());
 const discard=page.getByRole('button',{name:'Удалить незавершённую регистрацию',exact:true});
 await discard.waitFor();assert.equal(await discard.count(),1);
 page.once('dialog',d=>d.accept());await discard.click();
 await page.getByText('Регистрация удалена',{exact:true}).waitFor();
 assert.equal(await discard.count(),0);
 await select.selectOption('2');await page.getByRole('button',{name:'Создать ключ',exact:true}).click();
 await page.getByText(fixtureSecret+'1',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Закрыть ключ',exact:true}).click();
 assert.equal(await page.getByText(fixtureSecret+'1',{exact:true}).count(),0);
 await page.getByRole('button',{name:'Ключи подключения',exact:true}).click();
 await page.getByRole('button',{name:'Обновить',exact:true}).click();
 assert.equal(await page.getByText(fixtureSecret+'1',{exact:true}).count(),0);
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Отозвать',exact:true}).click();
 await page.getByText('Отозван',{exact:true}).waitFor();
 await select.selectOption('3');await page.getByRole('button',{name:'Создать ключ',exact:true}).click();
 await page.getByText(fixtureSecret+'2',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Карта',exact:true}).click();
 await page.getByRole('button',{name:'Ключи подключения',exact:true}).click();
 await page.getByRole('heading',{name:'Ключи подключения',exact:true}).waitFor();
 assert.equal(await page.getByText(fixtureSecret+'2',{exact:true}).count(),0);
 assert.equal(await page.evaluate(s=>JSON.stringify(localStorage).includes(s)||JSON.stringify(sessionStorage).includes(s),fixtureSecret),false);
 const prev=keyRequests;
 const guest=await browser.newPage();await mock(guest,cashier);await guest.goto(origin+'/#/enrollment');
 await guest.getByLabel('Пароль администратора').fill('fixture-password');await guest.getByRole('button',{name:'Войти',exact:true}).click();
 await guest.getByRole('button',{name:'Карта',exact:true}).waitFor();
 assert.equal(await guest.getByRole('button',{name:'Ключи подключения',exact:true}).count(),0);
 assert.equal(keyRequests,prev);
 console.log('PASS: enrollment UI admin-only, issue metadata, close/navigation cleanup, revoke and cashier denial');
}finally{await browser?.close();server.close();}
