import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true});
try {
 const page=await browser.newPage();
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const pc={id:'fixture-pc',name:'EZ1',number:1,status:'busy',approved:true,homeDownloadPolicy:true,lastHeartbeatAt:new Date().toISOString()};
 let allowed=false,version=1,reads=0,writes=0,pollStarted=false;
 let releasePoll;
 const delayed=new Promise(resolve=>{releasePoll=resolve;});
 await page.route('**/api/v1/admin/**',async route=>{
   const req=route.request(),path=new URL(req.url()).pathname;
   const reply=json=>route.fulfill({json,status:200,headers:{'access-control-allow-origin':'http://127.0.0.1:8788','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'}});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login'))return reply({token:'fixture-token',staff:admin,shift:null});
   if(path.endsWith('/me'))return reply({staff:admin,shift:null});
   if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',wallpaperUrl:null,logoUrl:null}});
   if(path.endsWith('/overview'))return reply({seats:[{pc,user:{displayName:'ez1'}}],calls:[],club:{free:0,total:1}});
   if(path.endsWith('/pcs'))return reply({items:[pc],zones:[]});
   if(path.endsWith('/download-requests')||path.endsWith('/private-events')||path.endsWith('/private-accounts'))return reply({items:[]});
   if(path.endsWith('/download-policy')){
     if(req.method()==='PATCH'){
       writes++;allowed=req.postDataJSON().allowGuestDownloads;version++;
       return reply({allowGuestDownloads:allowed,configVersion:version});
     }
     const snapshot={allowGuestDownloads:allowed,configVersion:version};
     if(++reads===2){pollStarted=true;await delayed;}
     return reply(snapshot);
   }
   return reply({});
 });
 await page.goto(process.env.ADMIN_TEST_URL||'http://127.0.0.1:8788/');
 await page.getByLabel('Пароль администратора').fill('fixture-password');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('button',{name:'Зал и устройства',exact:true}).click();
 await page.getByRole('button',{name:/EZ1/}).click();
 const enable=page.getByRole('button',{name:'Разрешить скачивания',exact:true});
 await enable.waitFor({timeout:10000});
 for(let i=0;i<70&&!pollStarted;i++)await new Promise(r=>setTimeout(r,100));
 assert(pollStarted,'background poll did not start');
 await enable.click();
 for(let i=0;i<30&&writes===0;i++)await new Promise(r=>setTimeout(r,100));
 assert.equal(writes,1,'click during pending polling must send PATCH immediately');
 await page.getByRole('button',{name:'Запретить скачивания',exact:true}).waitFor({timeout:5000});
 releasePoll();
 await new Promise(r=>setTimeout(r,500));
 assert.equal(await page.getByRole('button',{name:'Запретить скачивания',exact:true}).count(),1,'stale GET must not overwrite successful PATCH');
 await page.getByRole('button',{name:'Запретить скачивания',exact:true}).click();
 await enable.waitFor({timeout:5000});
 assert.equal(writes,2);assert.equal(allowed,false);
 console.log('PASS: click during delayed poll, stale GET ignored, toggle both directions');
}finally{await browser.close();}
