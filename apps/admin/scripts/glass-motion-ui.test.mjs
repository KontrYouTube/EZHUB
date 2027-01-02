import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const { chromium }=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(await readFile(target));}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const stats=[{id:'g1',title:'CS2',kind:'game',launches:14,durationMs:36000000},{id:'g2',title:'Steam',kind:'app',launches:18,durationMs:19500000},{id:'g3',title:'Chrome',kind:'app',launches:12,durationMs:15120000}];
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:['--headless=new'],ignoreDefaultArgs:['--headless=old']});
 const context=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block',reducedMotion:'no-preference'});
 const staff={id:'admin-fixture',name:'admin',role:'admin',active:true};
 const assetRequests=[];let usageRequests=0;
 await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url()),path=u.pathname;
   if(!path.startsWith('/api/v1/admin/')){if(u.origin===origin){if(/(?:obsidian|light)-3840x2160.*\.png/.test(path))assetRequests.push(path);return route.continue();}return route.abort();}
   const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS'};
   const reply=(json,status=200)=>route.fulfill({json,status,headers});
   if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff});
   if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF'},homeCustomization:true,usageEnabled:true});
   if(path.endsWith('/overview'))return reply({seats:[],calls:[],club:{free:0,total:0}});
   if(path.endsWith('/pcs'))return reply({items:[],zones:[]});
   if(path.endsWith('/home-usage')){usageRequests++;return reply({days:7,pcId:u.searchParams.get('pcId'),items:stats});}
   if(path.endsWith('/private-events')||path.endsWith('/private-accounts')||path.endsWith('/update-releases')||path.endsWith('/private-apps'))return reply({items:[]});
   return reply({});
 });
 const page=await context.newPage();page.setDefaultTimeout(10000);
 await page.goto(origin+'/#/hall');
 await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('button',{name:'Статистика',exact:true}).click();
 await page.getByRole('heading',{name:'Статистика',exact:true}).waitFor();
 await page.getByRole('figure',{name:'Популярность приложений и игр'}).waitFor();
 const ambient=page.locator('.ez-ambient-wallpaper');
 await ambient.waitFor({state:'attached',timeout:3000});
 assert.equal(await page.locator('.ez-ambient-glow').count(),3);
 const style=await ambient.evaluate(el=>({image:getComputedStyle(el).backgroundImage,duration:getComputedStyle(el).animationDuration}));
 assert.match(style.image,/obsidian-3840x2160/);assert.equal(style.duration,'12s');
 assert.equal(await ambient.evaluate(el=>getComputedStyle(el).opacity),'0.92');
 const depth=await page.evaluate(()=>{
  const layer=document.querySelector('.ez-ambient'),grid=document.querySelector('[data-ez-owner-grid]'),card=document.querySelector('[data-ez-layout-grid="stats-kpi"] [data-slot="card"]');
  return {viewport:layer.getBoundingClientRect().width===innerWidth&&layer.getBoundingClientRect().height===innerHeight,
   tracks:getComputedStyle(grid).gridTemplateColumns.split(' ').length,
   title:parseFloat(getComputedStyle(document.querySelector('.ez-page h1')).fontSize),
   glass:getComputedStyle(card).backgroundImage,
   blur:getComputedStyle(card).backdropFilter,
   sweep:getComputedStyle(layer,'::after').animationName,
   hit:getComputedStyle(layer).pointerEvents};
 });
 assert.equal(depth.viewport,true);assert.equal(depth.tracks,12);assert.ok(depth.title>=32);
 assert.match(depth.glass,/linear-gradient/);assert.match(depth.blur,/blur\(22px\)/);
 assert.equal(depth.sweep,'ez-light-sweep');assert.equal(depth.hit,'none');
 assert.match(await page.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--ez-background').trim()),/^3 3 3$/);
 await page.locator('.recharts-line-curve').waitFor({state:'visible'});
 assert.equal(await page.locator('.recharts-bar-rectangle').count(),0);
 assert.equal(await page.getByRole('list',{name:'Значения на графике'}).locator('[data-metric-value]').count(),3);
 assert.match(await page.getByRole('list',{name:'Значения на графике'}).locator('[data-metric-value]').first().textContent(),/10 ч/);
 const before=usageRequests;
 await page.getByRole('button',{name:'По запускам',exact:true}).click();
 assert.match(await page.getByRole('list',{name:'Значения на графике'}).locator('[data-metric-value]').first().textContent(),/18/);
 assert.equal(usageRequests,before,'sorting is local, no extra stats poll');
 await page.getByRole('button',{name:'Включить светлую тему'}).click();
 assert.equal(await page.locator('html').getAttribute('data-ezhub-theme'),'light');
 await page.waitForFunction(()=>getComputedStyle(document.querySelector('.ez-ambient-wallpaper')).backgroundImage.includes('light-3840x2160'));
 assert.match(await page.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--ez-background').trim()),/^242 244 246$/);
 assert.equal(await ambient.evaluate(el=>getComputedStyle(el).opacity),'0.94');
 await page.emulateMedia({reducedMotion:'reduce'});
 assert.equal(await ambient.evaluate(el=>getComputedStyle(el).animationName),'none');
 assert.equal(await page.locator('.ez-ambient').evaluate(el=>getComputedStyle(el,'::after').animationName),'none');
 assert.ok(await page.locator('.recharts-line-curve').count()>0);
 await page.getByRole('button',{name:'Меню аккаунта'}).click();
 await page.getByRole('menuitem',{name:'Выйти'}).waitFor();
 await page.keyboard.press('Escape');
 assert.equal(usageRequests,before,'theme and motion do not call stats API');
 assert.ok(assetRequests.some(x=>x.includes('obsidian-3840x2160'))&&assetRequests.some(x=>x.includes('light-3840x2160')),'both exact local wallpaper files requested');
 if(process.env.CAPTURE_DIR){await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:process.env.CAPTURE_DIR+'/stats-light.png'});await page.getByRole('button',{name:'Включить тёмную тему'}).click();await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:process.env.CAPTURE_DIR+'/stats-dark.png'});}
 await page.setViewportSize({width:390,height:844});
 assert.equal(await page.locator('[data-ez-owner-grid]').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),4);
 await page.locator('html').evaluate(el=>el.setAttribute('data-lite',''));
 assert.equal(await page.locator('[data-ez-layout-grid="stats-kpi"] [data-slot="card"]').first().evaluate(el=>getComputedStyle(el).backdropFilter),'none');
 await context.close();
 console.log('PASS: exact local wallpapers, themes, real chart/ranking, no extra stats requests, reduced motion and account menu');
}finally{await browser?.close();server.close();}
