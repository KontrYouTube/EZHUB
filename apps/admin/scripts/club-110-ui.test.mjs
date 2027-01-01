import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');const bytes=await readFile(target);res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(bytes);}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:['--headless=new'],ignoreDefaultArgs:['--headless=old']});
 const pc1={id:'e5e5e5e5-2222-4222-8222-222222222222',name:'EZ1',number:1,status:'busy',approved:true,maintenanceEnabled:false,shellConnected:false,readinessState:'ready',agentVersion:'1.1.0',shellVersion:'1.0.57',lastUpdateError:'hashMismatch',acSleepPolicy:'applied',lastHeartbeatAt:new Date().toISOString(),clubInventory:[{id:'11111111-1111-4111-8111-111111111111',title:'Counter-Strike 2',kind:'game',installed:true}]};
 const pc2={id:'e5e5e5e5-3333-4333-8333-333333333333',name:'EZ2',number:2,status:'offline',approved:true,clubInventory:pc1.clubInventory};
 let writes=0,requestedPc=null;
 async function fixture(role){
  const context=await browser.newContext({serviceWorkers:'block'});
  const staff={id:role+'-fixture',name:role,role,active:true};
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),m=req.method(),path=url.pathname;
   if(!path.startsWith('/api/v1/admin/'))return url.origin===origin?route.continue():route.abort();
   const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'};
   const reply=(json,status=200)=>route.fulfill({json,status,headers});
   if(m==='OPTIONS')return route.fulfill({status:204,headers});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff});
   if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF'},homeCustomization:true,usageEnabled:true});
   if(path.endsWith('/overview'))return reply({seats:[{pc:pc1,user:{displayName:'fixture-player'}},{pc:pc2,user:null}],calls:[],club:{free:0,total:2}});
   if(path.endsWith('/pcs'))return reply({items:[pc1,pc2],zones:[]});
   if(path.endsWith('/maintenance')){
    assert.equal(role,'admin');assert.equal(m,'PATCH');writes++;const {enabled}=req.postDataJSON();
    pc1.maintenanceEnabled=enabled;pc1.status=enabled?'maintenance':'busy';return reply({enabled});
   }
   if(path.endsWith('/private-apps'))return reply({version:'1',items:[]});
   if(path.endsWith('/home-usage')){
    requestedPc=url.searchParams.get('pcId');return reply({days:7,pcId:requestedPc,items:[{id:pc1.clubInventory[0].id,title:'Counter-Strike 2',kind:'game',launches:3,durationMs:3600000}]});
   }
   if(path.endsWith('/private-events')||path.endsWith('/private-accounts')||path.endsWith('/update-releases'))return reply({items:[]});
   return reply({});
  });
  const page=await context.newPage();page.setDefaultTimeout(15000);
  await page.goto(origin+'/#/hall');await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture-login');await page.getByRole('button',{name:'Войти',exact:true}).click();
  await page.getByRole('heading',{name:'Зал и устройства',exact:true}).waitFor();
  return {context,page};
 }
 const {context,page}=await fixture('admin');
 await page.locator('button[title="EZ1 · В игре"]').click();
 await page.getByText('Shell не подключён',{exact:true}).waitFor();
 await page.getByText('Последняя ошибка обновления',{exact:true}).waitFor();
 await page.getByText('Сон и гибернация от сети',{exact:true}).waitFor();
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Включить обслуживание',exact:true}).click();
 await page.getByRole('button',{name:'Завершить обслуживание',exact:true}).waitFor();assert.equal(writes,1);
 page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Завершить обслуживание',exact:true}).click();
 await page.getByRole('button',{name:'Включить обслуживание',exact:true}).waitFor();assert.equal(writes,2);
 await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'Игры',exact:true}).click();
 await page.getByText('Единый каталог · наличие на ПК',{exact:true}).waitFor();
 const row=page.getByRole('row').filter({hasText:'Counter-Strike 2'});
 assert.equal(await row.getByText('Есть',{exact:true}).count(),1);
 assert.equal(await row.getByText('—',{exact:true}).count(),4);
 await page.getByRole('button',{name:'Статистика',exact:true}).click();
 await page.getByLabel('Компьютер',{exact:true}).selectOption(pc1.id);
 await page.waitForFunction(()=>document.body.textContent.includes('Counter-Strike 2'));
 assert.equal(requestedPc,pc1.id);
 await context.close();
 const cash=await fixture('cashier');await cash.page.locator('button[title="EZ1 · В игре"]').click();
 await cash.page.getByText('Умная диагностика',{exact:true}).waitFor();
 assert.equal(await cash.page.getByRole('button',{name:'Включить обслуживание',exact:true}).count(),0);assert.equal(writes,2);
 await cash.context.close();
 console.log('PASS: 1.1 diagnostic facts, maintenance authorization, inventory unknown vs installed, per-PC stats filter');
}finally{await browser?.close();server.close();}
