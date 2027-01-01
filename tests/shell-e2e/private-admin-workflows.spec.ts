import { constants, createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const date = '2026-12-29T12:00:00Z';
const expires = () => new Date(Date.now() + 180_000).toISOString();
const event = { id:'1', at:date, action:'sessionOpen', username:'ez1', pcName:'EZ1' };

async function setup(page: Page, role: 'admin' | 'cashier' = 'admin') {
  const staff = { id:role, name:role, role, active:true };
  const policy = {
    version:1, processAllowlist:{mode:'deny',patterns:[]}, usb:{allowStorage:false,allowHid:true},
    explorer:{disableTaskManager:true,disableRun:true,disableSettings:true,hideTaskbar:true,
      disableAltTab:true,disableWinKey:true,blockedKeyCombos:['Win+R']}, kiosk:{allowVirtualKeyboard:false},
  };
  const state = { offline:false, forbidden:false, expired:false, putCount:0, issued:false, revoked:false, call:'open', commandAck:false, commandSent:0, pinEnabled:false };
  const pc = { id:'pc1', name:'EZ1', number:1, approved:true, status:'busy', homeDownloadPolicy:true };
  const code = 'fixture-test-enrollment-value';
  const key = { id:'key-fixture', number:2, createdAt:date, expiresAt:expires(),
    revokedAt:null, consumedAt:null, pcId:null, completedAt:null, status:'issued' };
  const call = { id:'c1', pcId:pc.id, pcName:pc.name, pcNumber:1, user:null,
    category:'help', message:'Нужна помощь', source:'direct', at:date, repeat:false, ackedBy:null, ackedAt:null };
  await page.route('**/api/v1/admin/**', async route => {
    const req=route.request(), path=new URL(req.url()).pathname.replace('/api/v1/admin/',''), method=req.method();
    const reply=(json:unknown,status=200)=>route.fulfill({json,status});
    switch (path) {
      case 'private-bootstrap': return reply({required:false});
      case 'private-login': return reply({staff,token:'fixture-token'});
      case 'me': return reply({staff});
      case 'logout': return reply({});
      case 'club': return reply({branding:{clubName:'EZHUB',accent:'#5743CE'},homeCustomization:true,usageEnabled:true});
      case 'pcs': return state.offline ? route.abort() : reply({items:[pc]});
      case 'overview': return state.expired ? reply({error:{code:'unauthorized'}},401) :
        reply({seats:[{pc,user:{displayName:'ez1'}}],calls:state.call==='resolved'?[]:[{...call,status:state.call}]});
      case 'private-events':return state.forbidden?reply({error:{code:'forbidden'}},403):reply({items:[event]});
      case 'private-accounts':return reply({items:[],manageable:false,allowFlexibleAccounts:false,cashiersEnabled:false});
      case 'desktop-exit-pin':
        if(method==='PUT'){
          expect(req.postDataJSON()).toEqual({pin:'14680',password:'fixture-reconfirm'});
          state.pinEnabled=true;
        }
        return reply({enabled:state.pinEnabled,updatedAt:state.pinEnabled?date:null});
      case 'pcs/pc1/command':
        state.commandSent++;return reply({ack:state.commandAck?{ok:true}:{ok:false,error:{code:'agentTimeout'}}});
      case 'private-apps':return reply({version:'v1',items:[{id:'steam',title:'Steam',exe:'steam.exe',category:'tool',enabled:true}]});
      case 'home-usage':return reply({days:Number(new URL(req.url()).searchParams.get('days')),items:[{id:'steam',title:'Steam',kind:'app',launches:7,durationMs:600000},{id:'cs2',title:'Counter-Strike 2',kind:'game',launches:3,durationMs:3600000}]});
      case 'policy':
        if(method==='PUT'){state.putCount++;return reply({error:{code:'conflict',message:'Policy changed'}},409);}
        return reply({policy:{...policy,version:state.putCount+1},custom:true});
      case 'update-releases':return reply({enabled:false,canApply:false,items:[]});
      case 'enrollment-keys':
        if(method==='POST'){state.issued=true;return reply({key:code,item:key});}
        return reply({items:state.issued?[state.revoked?{...key,status:'revoked',revokedAt:new Date().toISOString()}:key]:[]});
      case 'enrollment-keys/key-fixture/revoke':state.revoked=true;return reply({item:{...key,status:'revoked',revokedAt:new Date().toISOString()}});
      case 'calls/c1/ack':state.call='acked';return reply({call:{...call,status:'acked'},notified:true});
      case 'calls/c1/resolve':state.call='resolved';return reply({call:{...call,status:'resolved'}});
      default:return reply({error:{code:'notFound'}},404);
    }
  });
  return {state,code};
}

async function login(page: Page, hash='') {
  await page.goto('/'+hash);
  await page.getByLabel('Пароль администратора').fill('lab-test');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByRole('button',{name:'Переключить боковое меню'})).toBeVisible();
}

test('mobile drawer navigates, closes with Escape and keeps a hash route',async ({page})=>{
  await page.setViewportSize({width:390,height:844});
  await setup(page);
  await login(page,'#/clients');
  await expect(page.getByRole('heading',{name:'Настройки пользователей'})).toBeVisible();
  const toggle=page.getByRole('button',{name:'Переключить боковое меню'});
  await toggle.click();
  await expect(page.getByRole('dialog',{name:'Разделы'})).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await toggle.click();
  await page.getByRole('button',{name:'Статистика',exact:true}).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Популярные приложения'})).toBeVisible();
  await expect(page.getByText('Steam',{exact:true}).last()).toBeVisible();
  await expect(page).toHaveURL(/#\/reports$/);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('cashier survives 403 but loses the panel on session expiry',async ({page})=>{
  const {state}=await setup(page,'cashier');
  state.forbidden=true;
  await login(page,'#/clients');
  await expect(page.getByRole('heading',{name:'Обзор клуба'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Настройки пользователей'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Ключи подключения'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Обновления',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Журнал событий',exact:true}).click();
  await expect(page.getByText(/Не удалось получить журнал/)).toBeVisible();
  state.expired=true;
  await expect(page.getByRole('heading',{name:'Вход в панель управления'})).toBeVisible({timeout:8_000});
});

test('a one-time key clears when changing sections and stays out of browser storage',async ({page})=>{
  const {state,code}=await setup(page);
  await login(page,'#/enrollment');
  await page.getByLabel('Место для ключа').selectOption('2');
  await page.getByRole('button',{name:'Создать ключ'}).click();
  await expect(page.getByLabel('Одноразовый ключ подключения')).toHaveText(code);
  expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href]))).not.toContain(code);
  await page.getByRole('button',{name:'Обзор',exact:true}).click();
  await page.getByRole('button',{name:'Ключи подключения',exact:true}).click();
  await expect(page.getByText(code,{exact:true})).toHaveCount(0);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Отозвать',exact:true}).click();
  await expect.poll(()=>state.revoked).toBe(true);
});

test('overview handles calls and disables PC actions on connection loss',async ({page})=>{
  const {state}=await setup(page);
  await login(page);
  const panel=page.locator('[data-slot=card]').filter({has:page.getByRole('heading',{name:'Вызовы администратора'})});
  await expect(panel.getByText('Нужна помощь')).toBeVisible();
  await panel.getByRole('button',{name:'Иду',exact:true}).click();
  await expect(panel.getByText(/Принят/)).toBeVisible();
  await panel.getByRole('button',{name:'Закрыть вызов'}).click();
  await expect(panel.getByText('Нет активных вызовов.')).toBeVisible();
  await page.getByRole('button',{name:'Вызовы 0',exact:true}).click();
  await expect(page.getByRole('slider',{name:'Громкость'})).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:/EZ1/}).first().click();
  await expect(page.getByRole('dialog',{name:'EZ1'})).toBeVisible();
  state.offline=true;
  await expect(page.getByRole('button',{name:'Перезагрузить',exact:true})).toBeDisabled({timeout:8_000});
  await expect(page.getByRole('dialog').getByText('Нет актуальных данных')).toBeVisible();
});

test('policy refuses a conflicting save and can refresh the document',async ({page})=>{
  const {state}=await setup(page);
  await login(page,'#/control');
  const json=page.getByRole('textbox',{name:'Политика ПК (JSON)'});
  await expect(json).toBeEnabled();
  const version=JSON.parse(await json.inputValue());
  await json.fill(JSON.stringify({...version,usb:{...version.usb,allowStorage:true}}));
  await page.getByRole('button',{name:'Сохранить политику',exact:true}).click();
  await expect.poll(()=>state.putCount).toBe(1);
  await expect(page.getByRole('alert').last()).toBeVisible();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Обновить с сервера'}).click();
  await expect.poll(async()=>JSON.parse(await json.inputValue()).version).toBe(2);
  expect(JSON.parse(await json.inputValue()).usb.allowStorage).toBe(false);
});

test('signed MSI checks local format and resumes from a confirmed upload block', async ({page})=>{
  await setup(page);
  const blockSize=4*1024*1024;
  const file=Buffer.alloc(blockSize+8, 42);
  Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]).copy(file);
  const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
  const keys=generateKeyPairSync('rsa',{modulusLength:3072});
  const signatureOptions={padding:constants.RSA_PKCS1_PSS_PADDING,saltLength:32};
  const signed=(bytes:Buffer)=>sign('sha256',bytes,{...signatureOptions,key:keys.privateKey});
  const manifest={
    schema:1,version:'1.0.55',component:'agent',channel:'stable',size:file.length,
    sha256:hash(file),packageSignature:signed(file).toString('base64'),chunkSize:blockSize,
    chunkSha256:[hash(file.subarray(0,blockSize)),hash(file.subarray(blockSize))],
    publishedAt:new Date().toISOString(),expiresAt:expires(),
    publisherKeyId:hash(keys.publicKey.export({type:'spki',format:'der'})),releaseNotes:'Test signed release',
  };
  const raw=Buffer.from(JSON.stringify(manifest));
  const signature=signed(raw);
  expect(verify('sha256',raw,{...signatureOptions,key:keys.publicKey},signature)).toBe(true);
  const release={...manifest,id:hash(raw),status:'draft',chunkCount:2,uploadedChunks:[0],targets:[]};
  const activeRelease={...release,id:'a'.repeat(64),version:'1.0.54',status:'ready',targets:[{pcId:'pc1',number:1,state:'downloading',applyAuthorized:false,updatedAt:date,installedAgentVersion:null,installedShellVersion:null,errorCode:null}]};
  const writes:string[]=[];
  await page.route(/\/api\/v1\/admin\/update-releases(?:\/|$)/,async route=>{
    const req=route.request(),path=new URL(req.url()).pathname;
    if(req.method()==='GET') return route.fulfill({json:{enabled:true,canApply:false,chunkSize:blockSize,maxReleaseBytes:134217728,maxReleases:2,maxTotalBytes:268435456,items:[release,activeRelease]}});
    if(req.method()==='DELETE'){
      expect(path.endsWith(release.id)).toBe(true);
      writes.push('delete');
      release.status='retired';
      return route.fulfill({json:{item:release}});
    }
    writes.push(path.split('/').slice(-1)[0]!);
    if(path.endsWith('/chunks/1')) {
      expect(hash(req.postDataBuffer()!)).toBe(manifest.chunkSha256[1]);
      release.uploadedChunks=[0,1];
      return route.fulfill({json:{uploaded:true,index:1}});
    }
    if(path.endsWith('/finalize')) {
      expect(release.uploadedChunks).toEqual([0,1]);
      release.status='ready';
      return route.fulfill({json:{item:release}});
    }
    return route.fulfill({status:400,json:{error:{code:'validation'}}});
  });
  await login(page,'#/updates');
  await expect(page.getByLabel('Подписанный манифест JSON')).toHaveCount(0);
  await page.getByRole('button',{name:'Управление релизами'}).click();
  await expect(page.getByRole('dialog',{name:'Управление релизами'})).toBeVisible();
  await page.getByLabel('Подписанный манифест JSON').setInputFiles({name:'manifest.json',mimeType:'application/json',buffer:raw});
  await page.getByLabel('Файл подписи манифеста').setInputFiles({name:'manifest.sig',mimeType:'text/plain',buffer:Buffer.from(signature.toString('base64'))});
  const msi=page.getByLabel('Файл MSI');
  const upload=page.getByRole('button',{name:'Проверить и загрузить'});
  await msi.setInputFiles({name:'ClubShell.msi',mimeType:'application/octet-stream',buffer:Buffer.alloc(file.length)});
  await upload.click();
  await expect(page.getByText(/Файл MSI не соответствует/)).toBeVisible();
  expect(writes).toEqual([]);
  await msi.setInputFiles({name:'ClubShell.msi',mimeType:'application/octet-stream',buffer:file});
  await upload.click();
  await expect(page.getByText(/Релиз проверен сервером/)).toBeVisible();
  expect(writes).toEqual(['1','finalize']);
  const releaseDialog=page.getByRole('dialog',{name:'Управление релизами'});
  const protectedRow=releaseDialog.getByRole('row').filter({hasText:'1.0.54'});
  await expect(protectedRow.getByRole('button',{name:'Удалить пакет'})).toBeDisabled();
  const deleteButton=releaseDialog.getByRole('row').filter({hasText:'1.0.55'}).getByRole('button',{name:'Удалить пакет'});
  page.once('dialog',prompt=>prompt.dismiss());
  await deleteButton.click();
  expect(writes).toEqual(['1','finalize']);
  page.once('dialog',prompt=>prompt.accept());
  await deleteButton.click();
  await expect(releaseDialog.getByText('Пакет удалён.',{exact:true})).toBeVisible();
  expect(writes).toEqual(['1','finalize','delete']);
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Управление релизами'})).toHaveCount(0);
  await expect(page.getByText(/Автоматическая установка с сервера отключена/)).toBeVisible();
});

test('power commands need confirmation and only successful ACK reports delivery',async ({page})=>{
  const {state}=await setup(page);
  await login(page,'#/hall');
  await page.getByRole('button',{name:/EZ1/}).first().click();
  const dialog=page.getByRole('dialog',{name:'EZ1'});
  const reboot=dialog.getByRole('button',{name:'Перезагрузить',exact:true});
  page.once('dialog',prompt=>prompt.dismiss());
  await reboot.click();
  expect(state.commandSent).toBe(0);
  page.once('dialog',prompt=>prompt.accept());
  await reboot.click();
  await expect(dialog.getByText(/ПК не подтвердил команду/)).toBeVisible();
  state.commandAck=true;
  page.once('dialog',prompt=>prompt.accept());
  await reboot.click();
  await expect(dialog.getByText('Команда подтверждена ПК',{exact:true})).toBeVisible();
  expect(state.commandSent).toBe(2);
});

test('desktop PIN is confirmed with the admin password and removed from the form',async ({page})=>{
  const {state}=await setup(page);
  await login(page,'#/control');
  await page.getByRole('button',{name:'Установить PIN',exact:true}).click();
  await page.getByLabel('Новый PIN',{exact:true}).fill('14680');
  await page.getByLabel('Повторить PIN',{exact:true}).fill('14681');
  const confirm=page.getByRole('button',{name:'Сохранить PIN',exact:true});
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Повторить PIN',{exact:true}).fill('14680');
  await expect(confirm).toBeDisabled();
  await page.getByLabel('Текущий пароль администратора').fill('fixture-reconfirm');
  await confirm.click();
  await expect(page.getByText('Код включён',{exact:true})).toBeVisible();
  await expect(page.getByLabel('Новый PIN',{exact:true})).toHaveCount(0);
  expect(state.pinEnabled).toBe(true);
  expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,location.href]))).not.toContain('14680');
});


import { reportedRemoteInstall } from '../../apps/admin/src/remoteUpdateState';
test('a fresh matching pair confirms a manually installed release without authorizing remote apply', () => {
 const target={ state:'waiting' as const, updatedAt:'2026-12-29T10:00:00Z' };
 const pc={ approved:true,status:'idle',agentVersion:'1.0.50',shellVersion:'1.0.50',lastHeartbeatAt:'2026-12-29T10:01:00Z' };
 expect(reportedRemoteInstall(pc,target,'1.0.50')).toBe(true);
 expect(reportedRemoteInstall({...pc,shellVersion:'1.0.49'},target,'1.0.50')).toBe(false);
 expect(reportedRemoteInstall({...pc,status:'offline'},target,'1.0.50')).toBe(false);
 expect(reportedRemoteInstall({...pc,lastHeartbeatAt:'2026-12-29T09:59:00Z'},target,'1.0.50')).toBe(false);
 expect(reportedRemoteInstall({...pc,approved:false},target,'1.0.50')).toBe(false);
});

test('statistics compares real usage metrics and honors reduced motion',async ({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await setup(page);
  await login(page,'#/reports');
  const chart=page.getByRole('figure',{name:'Популярность приложений и игр'});
  await expect(chart).toBeVisible();
  await expect(chart).toContainText('Counter-Strike 2');
  await expect(chart).toContainText('Steam');
  await expect(chart.getByRole('button',{name:'По времени'})).toHaveAttribute('aria-pressed','true');
  await expect(chart.locator('[data-metric-value]').first()).toHaveText('1 ч 0 мин');
  await chart.getByRole('button',{name:'По запускам'}).click();
  await expect(chart.getByRole('button',{name:'По запускам'})).toHaveAttribute('aria-pressed','true');
  await expect(chart.locator('[data-metric-value]').first()).toHaveText('7');
  await expect(page.locator('.ez-page')).toHaveCSS('animation-name','none');
  await page.getByRole('button',{name:'Обзор',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Обзор клуба'})).toBeVisible();
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.getByRole('button',{name:'Статистика',exact:true}).click();
  await expect(chart).toBeVisible();
  await expect(page.locator('.ez-page')).toHaveCSS('animation-name','ez-page-enter');
});
test('account menu remains open until logout and supports keyboard dismissal',async ({page})=>{
  await setup(page);
  await login(page);
  const account=page.getByRole('button',{name:'Меню аккаунта'});
  await account.click();
  const item=page.getByRole('menuitem',{name:'Выйти'});
  await expect(item).toBeVisible();
  await page.waitForTimeout(350);
  await expect(item).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(item).toHaveCount(0);
  await account.click();
  await item.click();
  await expect(page.getByRole('heading',{name:'Вход в панель управления'})).toBeVisible();
});
test('private admin action toasts are animated, dismissible and never expose registration secrets',async ({page})=>{
  const {code}=await setup(page);
  await login(page,'#/enrollment');
  await page.getByLabel('Место для ключа').selectOption('2');
  await page.getByRole('button',{name:'Создать ключ'}).click();
  const toast=page.locator('[data-ez-toast]').filter({hasText:'Ключ подключения создан'});
  await expect(toast).toBeVisible();
  await expect(toast).not.toContainText(code);
  expect(await toast.evaluate(el=>getComputedStyle(el).animationName)).not.toBe('none');
  await toast.getByRole('button',{name:'Закрыть уведомление'}).click();
  await expect(toast).toHaveCount(0);
  await page.getByRole('button',{name:'Обзор',exact:true}).click();
  await page.getByRole('button',{name:'Ключи подключения',exact:true}).click();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'Отозвать',exact:true}).click();
  await expect(page.locator('[data-ez-toast]').filter({hasText:'Ключ отозван'})).toBeVisible();
  await page.getByRole('button',{name:'Меню аккаунта'}).click();
  await page.getByRole('menuitem',{name:'Выйти'}).click();
  await expect(page.locator('[data-ez-toast]')).toHaveCount(0);
});
