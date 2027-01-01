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
const executablePath=process.env.PLAYWRIGHT_EXECUTABLE || (existsSync(edge) ? edge : undefined);
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.woff2':'font/woff2','.json':'application/json'};

test('built Shell guest HUD has no chat control or support-chat polling', {timeout:60_000}, async ()=>{
  assert.ok(existsSync(dist+'index.html'),'Build @clubshell/shell before running the browser fixture');
  const root=resolve(dist);
  const server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://127.0.0.1');
      const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
      if(!file.startsWith(root+sep)) { res.writeHead(404);res.end();return; }
      const data=await readFile(file);
      res.writeHead(200,{'Content-Type':types[extname(file)]??'application/octet-stream','Cache-Control':'no-store'});
      res.end(data);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const origin='http://127.0.0.1:'+server.address().port;
  let browser;
  try{
    browser=await chromium.launch({headless:true,executablePath,args:['--headless=new','--disable-background-networking','--disable-component-update','--no-first-run'],ignoreDefaultArgs:['--headless=old']});
    const context=await browser.newContext({viewport:{width:1600,height:900},serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const page=await context.newPage();
    await page.addInitScript(()=>{
      let installed;
      window.__ezhubSupportCalls=0;
      Object.defineProperty(window,'__clubshellMock',{
        configurable:true,get:()=>installed,set:(mock)=>{
          installed=mock;
          for(const key of ['chat_support_list','chat_support_send']){
            const before=mock.registry[key];
            mock.registry[key]=(...args)=>{window.__ezhubSupportCalls++;return before(...args);};
          }
        },
      });
    });
    await page.goto(origin+'/?mock=auth#/home');
    await page.getByTestId('topbar-brand').waitFor({state:'visible'});
    await page.waitForFunction(()=>window.__clubshellMock?.state?.session?.id);
    assert.equal(await page.getByRole('button',{name:'Чат с админом',exact:true}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Заблокировать ПК',exact:true}).count(),0);
    await page.waitForTimeout(10_000);
    assert.equal(await page.evaluate(()=>window.__ezhubSupportCalls),0);
    assert.ok(await page.evaluate(()=>window.__clubshellMock.state.session.id),'guest session remains active');
    await context.close();
  }finally{
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
});
