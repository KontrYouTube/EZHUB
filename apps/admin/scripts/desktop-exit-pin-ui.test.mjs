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
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');const content=await readFile(target);res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(content);}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,...(process.env.PRIVATE_CHROMIUM?{args:['--headless=new'],ignoreDefaultArgs:['--headless=old']}: {})});
 let status={enabled:false,updatedAt:null},calls=0,mutations=0;
 const fixturePin='01234',fixturePassword='synthetic-password',unexpected='never-render-this-fixture-secret';
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const cashier={id:'fixture-cashier',name:'cashier',role:'cashier',active:true};
 function mock(page,staff){
   return page.route('**/api/v1/admin/**',async route=>{
     const req=route.request(),path=new URL(req.url()).pathname,m=req.method();
     const reply=json=>route.fulfill({json,status:200,headers:{'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'}});
     if(path.endsWith('/private-bootstrap'))return reply({required:false});
     if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff,shift:null});
     if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
     if(path.endsWith('/overview'))return reply({seats:[],calls:[],club:{free:0,total:0}});
     if(path.endsWith('/pcs'))return reply({items:[],zones:[]});
     if(path.endsWith('/policy'))return reply({policy:{version:1},custom:false});
     if(path.endsWith('/desktop-exit-pin')){
       calls++;assert.equal(staff.role,'admin','cashier must never query PIN settings');
       if(m==='PUT'){
          assert.deepEqual(req.postDataJSON(),{pin:fixturePin,password:fixturePassword});
          mutations++;status={enabled:true,updatedAt:new Date().toISOString()};
       }
       if(m==='DELETE'){
          assert.deepEqual(req.postDataJSON(),{password:fixturePassword});
          mutations++;status={enabled:false,updatedAt:new Date().toISOString()};
       }
       return reply({...status,pin:unexpected});
     }
     if(path.endsWith('/download-requests')||path.endsWith('/private-accounts'))return reply({items:[]});
     return reply({});
   });
 }
 const page=await browser.newPage();
 await mock(page,admin);await page.goto(origin+'/#/control');
 await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture-login');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('heading',{name:'PIN выхода на рабочий стол',exact:true}).waitFor();
 await page.getByText('Код отключён',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Установить PIN',exact:true}).click();
 const pin=page.getByLabel('Новый PIN',{exact:true}),confirm=page.getByLabel('Повторить PIN',{exact:true}),password=page.getByLabel('Текущий пароль администратора',{exact:true});
 const submit=page.getByRole('button',{name:'Сохранить PIN',exact:true});
 assert.equal(await pin.getAttribute('type'),'password');assert(await submit.isDisabled());
 await pin.fill(fixturePin);await confirm.fill('01235');await password.fill(fixturePassword);assert(await submit.isDisabled());
 await confirm.fill(fixturePin);await submit.click();
 await page.getByText('Код включён',{exact:true}).waitFor();
 assert.equal(mutations,1);assert.equal(await pin.count(),0);
 assert.equal(await page.getByText(unexpected,{exact:true}).count(),0);
 await page.getByRole('button',{name:'Отключить PIN',exact:true}).click();
 await password.fill(fixturePassword);await page.getByRole('button',{name:'Подтвердить отключение',exact:true}).click();
 await page.getByText('Код отключён',{exact:true}).waitFor();assert.equal(mutations,2);
 assert.equal(await page.evaluate(s=>JSON.stringify(localStorage).includes(s)||JSON.stringify(sessionStorage).includes(s),fixturePassword),false);
 await page.getByRole('button',{name:'Установить PIN',exact:true}).click();await pin.fill(fixturePin);
 await page.getByRole('button',{name:'Карта',exact:true}).click();await page.getByRole('button',{name:'Разрешения',exact:true}).click();
 await page.getByRole('button',{name:'Установить PIN',exact:true}).click();assert.equal(await pin.inputValue(),'');
 const prev=calls;
 const guest=await browser.newPage();await mock(guest,cashier);await guest.goto(origin+'/#/control');
 await guest.getByLabel('Пароль администратора',{exact:true}).fill('fixture-login');await guest.getByRole('button',{name:'Войти',exact:true}).click();
 await guest.getByRole('button',{name:'Карта',exact:true}).waitFor();
 assert.equal(await guest.getByRole('heading',{name:'PIN выхода на рабочий стол',exact:true}).count(),0);assert.equal(calls,prev);
 console.log('PASS: PIN settings admin-only, masked, matching, fresh-password set/disable, secret cleanup and no returned PIN display');
}finally{await browser?.close();server.close();}
