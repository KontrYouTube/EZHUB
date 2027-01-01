import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {crc32,deflateRawSync} from 'node:zlib';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=resolve(process.env.ADMIN_DIST_PATH||fileURLToPath(new URL('../dist/',import.meta.url)));
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.woff2':'font/woff2'};
const server=createServer(async(req,res)=>{
 const path=new URL(req.url,'http://127.0.0.1').pathname,target=resolve(dist,path==='/'?'index.html':path.slice(1));
 try{if(!target.startsWith(dist+sep))throw Error('bad path');res.writeHead(200,{'Content-Type':mime[extname(target)]??'application/octet-stream'});res.end(await readFile(target));}
 catch{res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
function makeZip(entries){
 let offset=0;const locals=[],central=[];
 for(const [name,raw] of entries){
  const n=Buffer.from(name),data=deflateRawSync(raw),l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(8,8);l.writeUInt32LE(crc32(raw),14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(crc32(raw),16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(raw.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  locals.push(l,n,data);central.push(c,n);offset+=l.length+n.length+data.length;
 }
 const dir=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,dir,end]);
}
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PRIVATE_CHROMIUM,headless:true,args:['--headless=new'],ignoreDefaultArgs:['--headless=old']});
 const context=await browser.newContext({serviceWorkers:'block'});
 const msi=Buffer.concat([Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]),Buffer.from('fixture-only-not-an-installer')]),hash=x=>createHash('sha256').update(x).digest('hex'),signature='A'.repeat(512);
 const manifest={schema:1,version:'1.0.55',component:'agent',channel:'stable',size:msi.length,sha256:hash(msi),packageSignature:signature,publishedAt:new Date(Date.now()-10000).toISOString(),expiresAt:new Date(Date.now()+900000).toISOString(),publisherKeyId:'b'.repeat(64),chunkSize:4194304,chunkSha256:[hash(msi)],releaseNotes:'Fixture'};
 const raw=Buffer.from(JSON.stringify(manifest)),releaseId=hash(raw),entries=[['ClubShell.msi',msi],['manifest.json',raw],['manifest.sig',Buffer.from(signature)]];
 const draft={id:releaseId,version:manifest.version,size:manifest.size,sha256:manifest.sha256,releaseNotes:manifest.releaseNotes,publishedAt:manifest.publishedAt,expiresAt:manifest.expiresAt,status:'draft',chunkCount:1,uploadedChunks:[],targets:[]};
 const state={enabled:true,canApply:false,chunkSize:4194304,maxReleaseBytes:134217728,maxReleases:2,maxTotalBytes:268435456,items:[]};
 const staff={id:'fixture-admin',name:'admin',role:'admin',active:true};let writes=0,rollouts=0;
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname,m=req.method();
  if(!path.startsWith('/api/v1/admin/'))return url.origin===origin?route.continue():route.abort();
  const headers={'access-control-allow-origin':origin,'access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PUT,DELETE,OPTIONS'};
  const reply=(json,status=200)=>route.fulfill({json,status,headers});
  if(m==='OPTIONS')return route.fulfill({status:204,headers});
  if(path.endsWith('/private-bootstrap'))return reply({required:false});
  if(path.endsWith('/private-login')||path.endsWith('/me'))return reply({token:'fixture-token',staff,shift:null});
  if(path.endsWith('/club'))return reply({branding:{clubName:'EZHUB',accent:'#9ADFFF',wallpaperUrl:null,logoUrl:null},features:{callAdmin:true,lockScreenPower:false},homeCustomization:true});
  if(path.endsWith('/overview'))return reply({seats:[],calls:[],club:{free:0,total:0}});
  if(path.endsWith('/pcs'))return reply({items:[],zones:[]});
  if(path.includes('/update-releases')){
   if(m==='GET')return reply(state);
   writes++;
   if(path.endsWith('/update-releases')&&m==='POST'){assert.deepEqual(req.postDataJSON(),{signedManifest:raw.toString('base64'),manifestSignature:signature});state.items=[draft];return reply({item:draft});}
   if(path.endsWith('/chunks/0')){assert.deepEqual(req.postDataBuffer(),msi);draft.uploadedChunks=[0];return reply({index:0,uploaded:true});}
   if(path.endsWith('/finalize')){draft.status='ready';return reply({item:draft});}
   rollouts++;throw Error('Unexpected deployment write');
  }
  return reply({items:[]});
 });
 const page=await context.newPage();page.setDefaultTimeout(8000);
 await page.goto(origin+'/#/updates');await page.getByLabel('Пароль администратора',{exact:true}).fill('fixture');await page.getByRole('button',{name:'Войти',exact:true}).click();
 await page.getByRole('button',{name:'Управление релизами',exact:true}).click();
 const input=page.getByLabel('Архив обновления ZIP',{exact:true}),submit=page.getByRole('button',{name:'Проверить и загрузить',exact:true});
 await input.setInputFiles({name:'bad.zip',mimeType:'application/zip',buffer:makeZip(entries.slice(0,2))});await submit.click();
 await page.getByText('Нужен ZIP с файлом ClubShell.msi, manifest.json и manifest.sig в корне архива.',{exact:true}).waitFor();assert.equal(writes,0);
 await input.setInputFiles({name:'update.zip',mimeType:'application/zip',buffer:makeZip(entries)});await submit.click();
 await page.getByText('Проверен сервером',{exact:true}).waitFor();assert.equal(writes,3);assert.equal(rollouts,0);
 assert.equal(await input.inputValue(),'');
 state.items=[];draft.status='draft';draft.uploadedChunks=[];
 await page.getByText('Загрузить три файла вручную',{exact:true}).click();assert(await page.getByLabel('Файл MSI',{exact:true}).isVisible());
 await page.getByLabel('Подписанный манифест JSON',{exact:true}).setInputFiles({name:'manifest.json',mimeType:'application/json',buffer:raw});
 await page.getByLabel('Файл подписи манифеста',{exact:true}).setInputFiles({name:'manifest.sig',mimeType:'text/plain',buffer:Buffer.from(signature)});
 await page.getByLabel('Файл MSI',{exact:true}).setInputFiles({name:'ClubShell.msi',mimeType:'application/x-msi',buffer:msi});
 await submit.click();await page.waitForFunction(()=>document.querySelector('input[aria-label="Файл MSI"]').value==='');assert.equal(writes,6);assert.equal(rollouts,0);
 console.log('ZIP UI: invalid archive rejected without network write; exactly signed files uploaded, no rollout, legacy picker available.');
}finally{if(browser)await browser.close();await new Promise(r=>server.close(r));}
