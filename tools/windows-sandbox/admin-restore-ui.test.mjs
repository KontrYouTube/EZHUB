import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=fileURLToPath(new URL('../../apps/admin/dist/',import.meta.url));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const target=resolve(dist,(new URL(req.url,'http://127.0.0.1').pathname==='/'?'index.html':new URL(req.url,'http://127.0.0.1').pathname.slice(1)));
 try{if(!target.startsWith(resolve(dist)+'\\'))throw Error('bad path');res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(await readFile(target));}catch{res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true});
try{
 const page=await browser.newPage();
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true};
 const pc={id:'fixture-pc',name:'EZ1',number:1,status:'busy',approved:true,homeDownloadPolicy:true};
 let branding={clubName:'EZHUB',accent:'#9ADFFF',theme:'default',wallpaperUrl:null,logoUrl:null,idle:{prices:false}};
 let catalog={version:'1',items:[{id:'steam',title:'Steam',exe:'steam.exe',enabled:true},{id:'epic',title:'Epic Games',exe:'EpicGamesLauncher.exe',enabled:false}]};
 let users=[{id:'fixture-user',username:'ez1',displayName:'EZ 1',role:'member',exists:true,active:true}],policy={version:1,explorer:{hideTaskbar:true}},changed=false,policyChanged=false;
 const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,PATCH,DELETE,OPTIONS'};
 await page.route('**/api/v1/admin/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,method=req.method();
  const reply=json=>route.fulfill({json,status:200,headers});
  if(path.endsWith('/private-bootstrap'))return reply({required:false});
  if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff:admin,shift:null});
  if(path.endsWith('/club')){if(method==='PATCH')branding=req.postDataJSON().branding;return reply({homeCustomization:true,branding,features:{callAdmin:true,lockScreenPower:false}});}
  if(path.endsWith('/overview'))return reply({seats:[{pc,user:{displayName:'ez1'}}],calls:[],club:{free:0,total:1}});
  if(path.endsWith('/pcs'))return reply({items:[pc],zones:[]});
  if(path.endsWith('/private-accounts')){if(method==='POST'){const body=req.postDataJSON();users=users.map(a=>a.username===body.username?{...a,role:body.role}:a);changed=true;}return reply({items:users});}
  if(path.endsWith('/private-apps')){if(method==='PUT'){const body=req.postDataJSON();catalog={...catalog,version:'2',items:catalog.items.map(a=>a.id===body.id?{...a,enabled:body.enabled}:a)};}return reply(catalog);}
  if(path.endsWith('/home-usage'))return reply({days:7,items:[{id:'fixture-app',kind:'app',title:'Chrome fixture',launches:3,durationMs:125000}]});
  if(path.endsWith('/policy')){if(method==='PUT'){policy={...req.postDataJSON(),version:2};policyChanged=true;}return reply({policy,custom:true});}
  if(path.endsWith('/download-requests')||path.endsWith('/private-events'))return reply({items:[]});
  return reply({});
 });
 await page.goto(origin);
 await page.getByLabel('Пароль администратора').fill('fixture-password');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 const rail=page.getByRole('navigation',{name:'Разделы',exact:true});
 await rail.waitFor();
 assert.equal(await page.locator('aside.glass-rail').count(),1);
 assert.equal(await rail.getByRole('button',{name:/Тарифы|Бонусы|Акции|Касса|Оплата|Магазин|Смена/i}).count(),0);
 await rail.getByRole('button',{name:'Карта',exact:true}).click();
 await page.getByRole('button',{name:/EZ1/}).click();
 await page.getByText('LAN IPv4',{exact:true}).waitFor();
 assert.equal(await page.locator('section.glass-side').count(),1);
 await page.getByRole('button',{name:'Интерфейс и логотипы',exact:true}).click();
 await page.getByRole('heading',{name:'Интерфейс и логотипы'}).waitFor();
 await page.getByLabel('Название клуба').fill('Restored club');
 await page.getByRole('button',{name:'Сохранить',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('h1')?.textContent==='Restored club');
 assert.equal(branding.clubName,'Restored club');
 await page.getByRole('button',{name:'Игры',exact:true}).click();
 await page.getByRole('heading',{name:'Игры и приложения'}).waitFor();
 await page.getByRole('button',{name:'+ Добавить игру',exact:true}).click();
 await page.getByLabel('Выбрать игру').selectOption('epic');await page.getByRole('button',{name:'Добавить',exact:true}).click();
 await page.getByText('Epic Games',{exact:true}).waitFor();
 assert.equal(catalog.items[1].enabled,true);
 await page.getByRole('button',{name:'Настройки пользователей',exact:true}).click();
 await page.getByText('EZ 1',{exact:true}).click();
 await page.getByLabel('Роль ez1',{exact:true}).selectOption('admin');
 page.once('dialog',d=>d.accept());
 await page.getByRole('button',{name:'Сохранить ez1'}).click();
 await page.waitForTimeout(100);assert(changed);assert.equal(users[0].role,'admin');
 await page.getByRole('button',{name:'Разрешения',exact:true}).click();
 await page.getByLabel('Политика ПК (JSON)').fill(JSON.stringify({version:1,explorer:{hideTaskbar:false}}));
 await page.getByRole('button',{name:'Сохранить политику'}).click();
 await page.waitForTimeout(100);assert(policyChanged);
 await page.getByRole('button',{name:'Статистика',exact:true}).click();
 await page.getByRole('heading',{name:'Статистика',exact:true}).waitFor();
 await page.getByText('Chrome fixture',{exact:true}).waitFor();
 console.log('PASS: original rail, no commercial navigation, map side panel, club name, catalogue, roles, policy, statistics');
}finally{await browser.close();server.close();}
