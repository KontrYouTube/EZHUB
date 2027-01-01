import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve('@playwright/test/package.json'))('playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE || (existsSync(edge) ? edge : undefined);
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
 '.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.json':'application/json'};

test('guest microphone test starts by click only and releases synthetic stream on stop, modal close and logout', {timeout:60_000}, async()=>{
 const root=resolve(dist);
 assert.ok(existsSync(resolve(root,'index.html')));
 const server=createServer(async(req,res)=>{
  try {
   const url=new URL(req.url,'http://127.0.0.1');
   const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
   if(!file.startsWith(root+sep)){res.writeHead(404);res.end();return;}
   const bytes=await readFile(file);
   res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream','Cache-Control':'no-store'});res.end(bytes);
  }catch{res.writeHead(404);res.end();}
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const origin='http://127.0.0.1:'+server.address().port;
 let browser;
 try {
  browser=await chromium.launch({headless:true,executablePath,args:['--headless=new','--disable-background-networking','--disable-component-update','--no-first-run','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--mute-audio'],ignoreDefaultArgs:['--headless=old']});
  const context=await browser.newContext({viewport:{width:1600,height:900},serviceWorkers:'block'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await context.addInitScript(()=>{
   const native = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
   window.syntheticMicrophoneStreams=[];
   navigator.mediaDevices.getUserMedia = async constraints=>{
    if(constraints.video!==false || !constraints.audio) throw new Error('Expected audio only');
    const stream=await native(constraints); // Chromium synthetic device only, never the machine's microphone.
    window.syntheticMicrophoneStreams.push(stream);return stream;
   };
  });
  const page=await context.newPage();
  await page.goto(origin+'/?mock=auth#/home');
  const open=page.getByRole('button',{name:'Проверить микрофон',exact:true});
  await open.waitFor({state:'visible'});
  const n=()=>page.evaluate(()=>window.syntheticMicrophoneStreams.length);
  const stopped=()=>page.evaluate(()=>window.syntheticMicrophoneStreams.every(s=>s.getTracks().every(t=>t.readyState==='ended')));
  assert.equal(await n(),0);
  await open.click();
  const modal=page.getByRole('dialog',{name:'Проверить микрофон'});
  await modal.waitFor();assert.equal(await n(),0);
  const start=modal.getByRole('button',{name:'Начать',exact:true});
  const active=modal.getByText('Микрофон включён. Говорите — вы должны слышать свой голос.',{exact:true});
  await start.click();await active.waitFor();assert.equal(await n(),1);
  await modal.getByRole('button',{name:'Остановить',exact:true}).click();
  await start.waitFor();assert.equal(await stopped(),true);
  await start.click();await active.waitFor();assert.equal(await n(),2);
  await modal.press('Escape');await modal.waitFor({state:'detached'});assert.equal(await stopped(),true);
  await open.click();await start.click();await active.waitFor();assert.equal(await n(),3);
  await page.evaluate(()=>window.__clubshellMock.simulate.authExpired('admin'));
  await modal.waitFor({state:'detached'});assert.equal(await stopped(),true);
  await context.close();
 } finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
});
