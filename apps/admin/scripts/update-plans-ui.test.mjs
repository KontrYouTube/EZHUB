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
 try{if(!target.startsWith(dist+sep))throw Error('bad path');res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(await readFile(target));}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:['--headless=new'],ignoreDefaultArgs:['--headless=old']});
 let plans=[],writes=0,cashierRequests=0,conflict=false;
 const admin={id:'fixture-admin',name:'admin',role:'admin',active:true},cashier={id:'fixture-cashier',name:'cashier',role:'cashier',active:true};
 const pc={id:'fixture-pc',name:'EZ1',number:1,status:'free',approved:true};
 async function fixture(staff){
  const context=await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url()),path=url.pathname,m=req.method();
   if(!path.startsWith('/api/v1/admin/'))return url.origin===origin?route.continue():route.abort();
   const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,OPTIONS'};
   const reply=(json,status=200)=>route.fulfill({json,status,headers});
   if(m==='OPTIONS')return route.fulfill({status:204,headers});
   if(path.endsWith('/private-bootstrap'))return reply({required:false});
   if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff,shift:null});
   if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
   if(path.endsWith('/overview'))return reply({seats:[{pc,user:null}],calls:[],club:{free:1,total:1}});
   if(path.endsWith('/pcs'))return reply({items:[pc],zones:[]});
   if(path.includes('/update-plans')){
    if(staff.role==='cashier'){cashierRequests++;return reply({error:{code:'forbidden',message:'Forbidden'}},403);}
    if(m==='GET')return reply({items:plans,limit:1000});
    const body=req.postDataJSON();
    writes++;
    if(m==='POST'){
     assert.deepEqual(body,{title:'Новая функция',description:'Проверка плана',status:'planned'});
     const item={id:'fixture-plan',assignee:'anton',...body,revision:1,createdAt:'2026-12-29T15:00:00Z',updatedAt:'2026-12-29T15:00:00Z'};
     plans=[item];return reply({item},201);
    }
    if(m==='PUT'){
     if(conflict)return reply({error:{code:'conflict',message:'Changed'}},409);
     assert.equal(body.revision,plans[0].revision);
     const item={...plans[0],...body,revision:body.revision+1,updatedAt:'2026-12-29T15:01:00Z'};
     plans=[item];return reply({item});
    }
    throw Error('Unexpected API method');
   }
   if(path.endsWith('/private-accounts')||path.endsWith('/private-events'))return reply({items:[]});
   if(path.endsWith('/update-releases'))return reply({enabled:false,items:[]});
   return reply({});
  });
  return context;
 }
 const adminContext=await fixture(admin),page=await adminContext.newPage();
 page.setDefaultTimeout(8000);
 await page.goto(origin+'/#/roadmap');
 await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture');
 await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('heading',{name:'Будущие обновления',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Будущие обновления',exact:true}).count(),1);
 await page.getByRole('button',{name:'Добавить план',exact:true}).click();
 await page.getByLabel('Название плана',{exact:true}).fill('Новая функция');
 await page.getByLabel('Описание',{exact:true}).fill('Проверка плана');
 await page.getByLabel('Исполнитель плана',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Исполнитель плана',{exact:true}).inputValue(),'');
 await page.getByRole('button',{name:'Сохранить план',exact:true}).click();
 await page.getByRole('heading',{name:'Новая функция',exact:true}).waitFor();
 assert.equal(writes,1);
 await page.reload();
 const row=page.locator('article').filter({has:page.getByRole('button',{name:'Новая функция',exact:true})});
 await row.waitFor();
 assert.equal(await row.getByText('Проверка плана',{exact:true}).count(),0);
 assert.equal(await row.locator('time').count(),0);
 assert.equal(await row.getByRole('button',{name:/Редактировать|Изменить/}).count(),0);
 const quick=row.getByRole('combobox',{name:'Статус Новая функция',exact:true});
 assert.equal(await quick.inputValue(),'planned');
 const owner=row.getByRole('combobox',{name:'Исполнитель Новая функция',exact:true});
 assert.equal(await owner.inputValue(),'anton');
 assert.deepEqual(await row.locator('select').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label'))),['Статус Новая функция','Исполнитель Новая функция']);
 await owner.selectOption('alfred');
 await page.getByText('Исполнитель обновлён',{exact:true}).waitFor();
 assert.equal(plans[0].assignee,'alfred');assert.equal(writes,2);
 assert.equal(plans[0].status,'planned');assert.equal(plans[0].description,'Проверка плана');
 await page.getByRole('button',{name:/^Антон/}).click();
 await page.getByText('У этого исполнителя нет планов с выбранным статусом.',{exact:true}).waitFor();
 await page.getByRole('button',{name:/^Alfred/}).click();
 await row.waitFor();
 await page.getByRole('button',{name:'Все исполнители',exact:true}).click();
 await quick.selectOption('completed');
 await page.getByText('Статус обновлён',{exact:true}).waitFor();
 assert.equal(plans[0].status,'completed');assert.equal(plans[0].assignee,'alfred');assert.equal(writes,3);
 assert.equal(plans[0].title,'Новая функция');assert.equal(plans[0].description,'Проверка плана');
 assert.equal(await quick.inputValue(),'completed');
 await page.getByRole('button',{name:/^В планах/}).click();
 await page.getByText('В этом статусе пока нет планов.',{exact:true}).waitFor();
 await page.getByRole('button',{name:/^Выполнено/}).click();
 await row.waitFor();
 await page.getByRole('button',{name:/^Все/}).click();
 // Another administrator changes the plan while our compact row is still stale.
 conflict=true;
 plans=[{...plans[0],status:'postponed',description:'Изменено в другой сессии',revision:plans[0].revision+1}];
 await quick.selectOption('rejected');
 await page.getByRole('alert').filter({hasText:'План изменили в другой сессии'}).first().waitFor();
 await page.waitForFunction(()=>document.querySelector('select[aria-label="Статус Новая функция"]')?.value==='postponed');
 assert.equal(plans[0].status,'postponed');assert.equal(plans[0].description,'Изменено в другой сессии');
 assert.equal(await row.getByText('Изменено в другой сессии',{exact:true}).count(),0);
 conflict=false;
 await row.getByRole('button',{name:'Новая функция',exact:true}).click();
 const dialog=page.getByRole('dialog');
 await dialog.waitFor();
 assert.equal(await dialog.getByLabel('Название плана',{exact:true}).inputValue(),'Новая функция');
 assert.equal(await dialog.getByLabel('Описание',{exact:true}).inputValue(),'Изменено в другой сессии');
 assert.equal(await dialog.getByLabel('Статус плана',{exact:true}).inputValue(),'postponed');
 assert.equal(await dialog.getByLabel('Исполнитель плана',{exact:true}).inputValue(),'alfred');
 assert.equal(await dialog.locator('time').count(),2);
 await dialog.getByLabel('Описание',{exact:true}).fill('Полная правка');
 await dialog.getByRole('button',{name:'Сохранить план',exact:true}).click();
 await page.getByText('План обновлён',{exact:true}).waitFor();
 await dialog.waitFor({state:'hidden'});
 assert.equal(plans[0].description,'Полная правка');assert.equal(plans[0].assignee,'alfred');
 conflict=true;
 await row.getByRole('button',{name:'Новая функция',exact:true}).click();
 await dialog.getByLabel('Описание',{exact:true}).fill('Моя несохранённая редакция');
 await dialog.getByRole('button',{name:'Сохранить план',exact:true}).click();
 await dialog.getByRole('alert').filter({hasText:'изменили в другой сессии'}).first().waitFor();
 assert.equal(await dialog.getByLabel('Описание',{exact:true}).inputValue(),'Моя несохранённая редакция');

 await adminContext.close();
 const cashierContext=await fixture(cashier),cashierPage=await cashierContext.newPage();
 await cashierPage.goto(origin+'/#/roadmap');
 await cashierPage.locator('input[autocomplete=username]').fill('cashier');
 await cashierPage.getByLabel('Пароль администратора',{exact:true}).fill('fixture');
 await cashierPage.getByRole('button',{name:'Войти',exact:true}).click();
 await cashierPage.getByRole('heading',{name:'Обзор клуба',exact:true}).waitFor();
 assert.equal(await cashierPage.getByRole('button',{name:'Будущие обновления',exact:true}).count(),0);
 assert.equal(await cashierPage.getByRole('heading',{name:'Будущие обновления',exact:true}).count(),0);
 assert.equal(cashierRequests,0);
 await cashierContext.close();
 console.log('Roadmap compact UI: quick status and assignee, filter, details, revision conflict and cashier exclusion passed');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
