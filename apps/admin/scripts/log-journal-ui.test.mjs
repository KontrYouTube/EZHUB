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
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:["--headless=new"],ignoreDefaultArgs:["--headless=old"]});
 // Model a remote administrator whose machine uses a completely different timezone.
 const page=await browser.newPage({timezoneId:'America/Los_Angeles'});
 await page.addInitScript(()=>localStorage.setItem('clubshell.admin.lang','en'));
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const pc={id:'fixture-pc',name:'EZ1',number:1,status:'free',approved:true,homeDownloadPolicy:true};
 let downloads=false,individualCalls=0,policyWrites=0;
 const events=[
  {id:'older',at:'2026-12-26T23:55:00+05:00',action:'download:approved',username:'old-marker',pcName:'EZ1'},
  {id:'newer',at:'2026-12-26 20:00:12',action:'sessionOpen',username:'new-marker',pcName:'EZ1'},
  {id:'middle',at:'2026-12-26T19:00:00Z',action:'sessionEnd',username:'middle-marker',pcName:'EZ1'},
 ];
 await page.route('**/api/v1/admin/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   const reply=json=>route.fulfill({json,status:200,headers:{'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'}});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff:admin,shift:null});
   if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
   if(path.endsWith('/overview'))return reply({seats:[{pc,user:null}],calls:[],club:{free:1,total:1}});
   if(path.endsWith('/pcs'))return reply({items:[pc],zones:[]});
   if(path.endsWith('/private-events'))return reply({items:events});
   if(path.includes('/download-requests')){individualCalls++;return reply({items:[]});}
   if(path.endsWith('/pcs/fixture-pc/download-policy')){
     if(route.request().method()==='PATCH'){assert.deepEqual(route.request().postDataJSON(),{allowGuestDownloads:true});downloads=true;policyWrites++;}
     return reply({allowGuestDownloads:downloads,configVersion:policyWrites+1});
   }
   if(path.endsWith('/private-accounts'))return reply({items:[]});
   return reply({});
 });
 await page.goto(origin+'/#/events');
 assert.equal(await page.locator('html').getAttribute('lang'),'ru');
 assert.equal(await page.getByLabel('Язык',{exact:true}).count(),0);
 await page.getByLabel('Пароль администратора').fill('fixture');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 const heading=page.getByRole('heading',{name:'Журнал событий',exact:true});
 await heading.waitFor({timeout:10000});
 await page.getByText('EZ1 · new-marker',{exact:true}).waitFor();
 const body=await page.locator('body').innerText();
 assert(body.indexOf('new-marker')<body.indexOf('middle-marker'));
 assert(body.indexOf('middle-marker')<body.indexOf('old-marker'));
 assert.match(body,/27\.12\.2026.*01:00:12/);
 assert.match(await heading.evaluate(e=>getComputedStyle(e).fontFamily),/^Verdana/i);
 assert.match(await page.locator('body').evaluate(e=>getComputedStyle(e).fontFamily),/^Verdana/i);
 assert.match(body,/Скачивание разрешено/);
 assert.equal(await page.getByText('Запросы на скачивание',{exact:true}).count(),0);
 assert.equal(await page.getByLabel('Язык',{exact:true}).count(),0);
 await page.evaluate(()=>{location.hash='#/downloads'});
 await page.getByTitle('EZ1 · Свободен').click();
 await page.getByRole('button',{name:'Разрешить скачивания',exact:true}).click();
 await page.getByRole('button',{name:'Запретить скачивания',exact:true}).waitFor();
 assert.equal(policyWrites,1);assert.equal(individualCalls,0);
 console.log('PASS: journal sorts unordered mixed-zone dates, renders Astana time, uses Verdana body and heading');
}finally{await browser?.close();server.close();}
