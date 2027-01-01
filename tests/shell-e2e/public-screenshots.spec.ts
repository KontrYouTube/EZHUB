import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const copy = JSON.parse(readFileSync(new URL('../../apps/shell/src/i18n/ru.json', import.meta.url), 'utf8'));
const output = fileURLToPath(new URL('../../docs/screenshots/', import.meta.url));
mkdirSync(output, { recursive: true });

async function isolate(page: Page) {
  // Never read live endpoints or user information while building documentation.
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    return ['127.0.0.1','localhost'].includes(u.hostname) ? route.fallback() : route.abort();
  });
}
async function capture(page: Page, name: string) {
  await page.evaluate(async () => { await document.fonts.ready; });
  await page.screenshot({ path: output + name + '.png', animations: 'disabled', caret: 'hide', timeout: 30000 });
}

async function openPrivateFixture(page: Page, username: 'ez5' | 'admin'): Promise<void> {
  await page.goto('/#/lock');
  await expect(page.getByLabel(copy.lock.username, { exact: true })).toBeVisible();
  await expect(page.getByLabel(copy.lock.password, { exact: true })).toBeVisible();
  // The browser-only test transport represents the unlimited session returned by the private server.
  // Do not add privileged mock behavior to the production command registry.
  await page.evaluate(
    async ({ username }) => {
      const mock = (window as any).__clubshellMock;
      const data = await import('/src/mocks/data.ts');
      const user = {
        ...structuredClone(data.USER),
        username,
        displayName: username === 'admin' ? 'Demo admin' : 'Demo player',
        role: username === 'admin' ? 'admin' : 'member',
        balance: { ...data.USER.balance, amount: 0 },
      };
      const session = {
        ...structuredClone(data.SESSION),
        userId: user.id,
        tariffId: '00000000-0000-0000-0000-000000000099',
        isPrepaid: false,
        secondsLeft: -1,
        endsAt: null,
        cost: { ...data.SESSION.cost, amount: 0 },
      };
      const attempts: { command: string; username?: string; passwordWasSupplied?: boolean }[] = [];
      (window as any).__privateFixture = attempts;
      mock.registry.auth_login = async ({ req }: any) => {
        if (req.username !== username || req.password !== 'fixture-player-password')
          throw { code: 'unauthorized', message: 'Fixture denied' };
        mock.state.user = user;
        mock.state.session = session;
        return { user, session, expiresAt: new Date(Date.now() + 3600000).toISOString(), mode: 'online' };
      };
      for (const command of Object.keys(mock.registry).filter(
        (k) => k.startsWith('wallet_') || k === 'session_start' || k === 'session_extend',
      )) {
        mock.registry[command] = async () => {
          attempts.push({ command });
          throw { code: 'forbidden', message: 'Commercial functions are unavailable in the private fixture' };
        };
      }
      const call = mock.registry.sys_call_admin;
      mock.registry.sys_call_admin = async (args: any) => {
        attempts.push({ command: 'sys_call_admin' });
        return call(args);
      };
      mock.registry.sys_admin_desktop = async (args: any) => {
        attempts.push({
          command: 'sys_admin_desktop',
          username: args.username,
          passwordWasSupplied: args.password === 'fixture-wrong-admin',
          ...(args.currentAdminSession === true ? { currentAdminSession: true } : {}),
        });
        throw { code: 'unauthorized', message: 'Fixture denied', details: { reason: 'badCredentials' } };
      };
    },
    { username },
  );
  await expect(page.getByRole('tablist', { name: copy.lock.chooseMethod })).toHaveCount(0);
  await page.getByLabel(copy.lock.username, { exact: true }).fill(username);
  await page.getByLabel(copy.lock.password, { exact: true }).fill('fixture-player-password');
  await page.getByRole('button', { name: copy.lock.login, exact: true }).click();
  await expect(page).toHaveURL(/#\/home$/);
}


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
  const pcs = [pc,...Array.from({length:4},(_,i)=>({id:'pc'+(i+2),name:'EZ'+(i+2),number:i+2,approved:true,status:['free','busy','maintenance','offline'][i],homeDownloadPolicy:true}))];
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
      case 'pcs': return state.offline ? route.abort() : reply({items:pcs,zones:[]});
      case 'overview': return state.expired ? reply({error:{code:'unauthorized'}},401) :
        reply({seats:pcs.map((pc,i)=>({pc,user:pc.status==='busy'?{displayName:'Demo player '+(i+1)}:null})),calls:state.call==='resolved'?[]:[{...call,status:state.call}]});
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


test('capture real kiosk UI with isolated player fixture', async ({ page }) => {
  await isolate(page);
  await page.goto('/#/lock');
  await expect(page.getByLabel(copy.lock.username, { exact:true })).toBeVisible();
  await capture(page,'client-login');
  await openPrivateFixture(page,'ez5');
  await expect(page.getByRole('region',{name:copy.privateClub.account})).toContainText(/Demo player|ez5/);
  await capture(page,'client-home');
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    mock.registry.apps_list = async () => [
      { id:'d1111111-1111-4111-8111-111111111111',title:'Steam',exePath:'C:\\Demo\\Steam.exe',iconUrl:'',category:'tool',allowed:true },
      { id:'d2222222-2222-4222-8222-222222222222',title:'Chrome',exePath:'C:\\Demo\\Chrome.exe',iconUrl:'',category:'tool',allowed:true },
      { id:'d3333333-3333-4333-8333-333333333333',title:'Roblox',exePath:'C:\\Demo\\Roblox.exe',iconUrl:'',category:'tool',allowed:true },
    ];
  });
  await page.getByRole('navigation',{name:copy.common.menu}).getByRole('link',{name:copy.apps.title}).click();
  await expect(page.getByText('Steam',{exact:true}).first()).toBeVisible({timeout:15000});
  await capture(page,'client-applications');
});

test('capture real admin UI with isolated synthetic devices', async ({ page }) => {
  await isolate(page);
  await setup(page);
  await page.goto('http://127.0.0.1:1437/#/map');
  await expect(page.getByRole('heading',{name:'Вход в панель управления'})).toBeVisible();
  await expect(page.getByLabel('Пароль администратора')).toBeVisible();
  await capture(page,'admin-login');
  await page.getByLabel('Пароль администратора').fill('fixture-admin-password');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Игровые компьютеры'})).toBeVisible({timeout:20000});
  await expect(page.getByRole('heading',{name:'EZ1',exact:true})).toBeVisible();
  await capture(page,'admin-overview');
  await page.getByRole('button',{name:'Зал и устройства',exact:true}).click();
  await expect(page.getByRole('button',{name:/EZ1/})).toBeVisible();
  await capture(page,'admin-devices');
});
