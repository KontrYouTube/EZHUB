import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(await readFile(target));}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser,releaseOverview;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:['--headless=new'],ignoreDefaultArgs:['--headless=old']});
 const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block',reducedMotion:'no-preference'});
 const staff={id:'fixture-admin',name:'admin',role:'admin',active:true};
 let status='free',overviewRequests=0,statsRequests=0;
 const gate=new Promise(r=>{releaseOverview=r});
 const pc=()=>({id:'synthetic-pc',name:'EZ1',number:1,approved:true,status,agentVersion:'1.0.57',shellVersion:'1.0.57'});
 await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),path=u.pathname;
   if(!path.startsWith('/api/v1/admin/'))return u.origin===origin?route.continue():route.abort();
   const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'};
   const reply=(json,status=200)=>route.fulfill({json,status,headers});
   if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-only',staff});
   if(path.endsWith('/club'))return reply({branding:{clubName:'Synthetic club',accent:'#9ADFFF'},homeCustomization:true,usageEnabled:true});
   if(path.endsWith('/overview')){overviewRequests++;await gate;return reply({seats:[{pc:pc(),user:null}],calls:[],club:{free:1,total:1}});}
   if(path.endsWith('/pcs'))return reply({items:[pc()],zones:[]});
   if(path.endsWith('/home-usage')){statsRequests++;return reply({days:7,pcId:null,items:[{id:'app1',title:'Fixture app',kind:'app',launches:4,durationMs:60000}]});}
   return reply({items:[],threads:[],unreadCount:0});
 });
 const page=await context.newPage();page.setDefaultTimeout(12000);
 await page.addInitScript(()=>{
  window.ezStarts=[];
  document.addEventListener('animationstart',e=>{
    if(['ez-route-arrive','ez-tile-arrive','ez-value-arrive'].includes(e.animationName))
      window.ezStarts.push({name:e.animationName,route:e.target.closest('[data-ez-route]')?.getAttribute('data-ez-route'),tile:e.target.hasAttribute('data-ez-motion-tile')});
  });
 });
 await page.goto(origin+'/#/map');
 await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 const loader=page.getByRole('status',{name:'Загрузка компьютеров'});
 await loader.waitFor();
 assert.equal(await loader.locator('[data-slot="skeleton"]').count(),5);
 assert.equal(await page.locator('[data-ez-motion-tile]').count(),0,'unknown seats must not be shown before the first response');
 assert.equal(await loader.locator('[data-slot="skeleton"]').first().evaluate(e=>getComputedStyle(e,'::after').animationName),'ez-skeleton-sheen');
 await page.emulateMedia({reducedMotion:'reduce'});
 assert.equal(await loader.locator('[data-slot="skeleton"]').first().evaluate(e=>getComputedStyle(e,'::after').animationName),'none');
 await page.emulateMedia({reducedMotion:'no-preference'});
 releaseOverview();
 const tiles=page.locator('[data-ez-motion-tile]');
 await tiles.first().waitFor();
 assert.equal(await tiles.count(),5);
 const delays=await tiles.evaluateAll(nodes=>nodes.map(e=>Number.parseFloat(getComputedStyle(e).animationDelay)*1000));
 assert.deepEqual(delays,[0,44,88,132,176]);
 await page.waitForFunction(()=>window.ezStarts.filter(a=>a.tile&&a.name==='ez-tile-arrive').length===5);
 await page.waitForFunction(()=>document.querySelector('[data-ez-motion-tile]')?.getAnimations().every(a=>a.playState==='finished'||a.playState==='idle'));
 const snapshot=await page.evaluate(()=>{const tile=document.querySelector('[data-ez-motion-tile]');window.ezFirstTile=tile;return window.ezStarts.filter(a=>a.tile).length});
 // Existing visibility refresh changes status without unmounting or replaying tiles.
 const count=overviewRequests;status='busy';
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await page.waitForFunction(()=>document.querySelector('[data-ez-motion-tile]')?.title.includes('В игре')||document.querySelector('[data-ez-motion-tile]')?.title.includes('Занят'));
 assert.ok(overviewRequests>count);
 assert.equal(await page.evaluate(()=>window.ezFirstTile===document.querySelector('[data-ez-motion-tile]')),true);
 assert.equal(await page.evaluate(()=>window.ezStarts.filter(a=>a.tile).length),snapshot);
 await page.getByRole('button',{name:'Статистика',exact:true}).click();
 await page.locator('[data-ez-route="stats"]').waitFor();
 await page.getByRole('figure',{name:'Популярность приложений и игр'}).waitFor();
 assert.equal(await page.locator('[data-ez-route="stats"]').evaluate(e=>getComputedStyle(e).animationName),'ez-route-arrive');
 await page.waitForFunction(()=>window.ezStarts.some(a=>a.name==='ez-route-arrive'&&a.route==='stats'));
 const statsBefore=statsRequests;
 await page.getByRole('button',{name:'По запускам',exact:true}).click();
 assert.equal(statsRequests,statsBefore);
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.getByRole('button',{name:'Обзор',exact:true}).click();
 await page.locator('[data-ez-route="overview"]').waitFor();
 assert.equal(await page.locator('[data-ez-route="overview"]').evaluate(e=>getComputedStyle(e).animationName),'none');
 assert.equal(await page.locator('[data-ez-motion-tile]').first().evaluate(e=>getComputedStyle(e).animationName),'none');
 console.log('PASS: delayed loading shimmer, ordered tile reveal, stable heartbeat refresh, route transitions, no new statistics calls, reduced motion');
 await context.close();
}finally{releaseOverview?.();await browser?.close();server.close();}
