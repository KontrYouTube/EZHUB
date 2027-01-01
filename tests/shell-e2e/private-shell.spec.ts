import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

const copy = JSON.parse(readFileSync(new URL('../../apps/shell/src/i18n/ru.json', import.meta.url), 'utf8'));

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
        displayName: username,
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

test('program card list follows desktop catalogue changes automatically without Refresh', async ({ page }) => {
  await openPrivateFixture(page, 'ez5');
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    (window as any).__fixturePrograms = [
      { id: 'd1111111-1111-4111-8111-111111111111', title: 'Fixture Initial Shortcut', exePath: 'C:\\Games\\Initial.exe', iconUrl: '', category: 'tool', allowed: true },
    ];
    mock.registry.apps_list = async () => structuredClone((window as any).__fixturePrograms);
  });
  await page.getByRole('navigation', { name: copy.common.menu }).getByRole('link', { name: copy.apps.title }).click();
  await expect(page.getByText('Fixture Initial Shortcut', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    (window as any).__fixturePrograms.push(
      { id: 'd2222222-2222-4222-8222-222222222222', title: 'Fixture New Shortcut', exePath: 'C:\\Games\\New.exe', iconUrl: '', category: 'tool', allowed: true },
      { id: 'd3333333-3333-4333-8333-333333333333', title: 'Fixture Blocked Shortcut', exePath: '', iconUrl: '', category: 'tool', allowed: false },
    );
  });
  await expect(page.getByText('Fixture New Shortcut', { exact: true })).toBeVisible({ timeout: 12000 });
  await expect(page.getByRole('button', { name: /Fixture Blocked Shortcut/ })).toBeDisabled();
  await page.evaluate(() => {
    (window as any).__fixturePrograms = (window as any).__fixturePrograms.filter((a: any) => a.title !== 'Fixture Initial Shortcut');
  });
  await expect(page.getByText('Fixture Initial Shortcut', { exact: true })).toHaveCount(0, { timeout: 12000 });
});

test('private shell uses password sign-in and opens a free unlimited session with zero balance', async ({ page }) => {
  await openPrivateFixture(page, 'ez5');
  const nav = page.getByRole('navigation', { name: copy.common.menu });
  await expect(nav.getByRole('link')).toHaveCount(2);
  await expect(nav.getByRole('link', { name: copy.desktop.nav.home })).toBeVisible();
  await expect(nav.getByRole('link', { name: copy.apps.title })).toBeVisible();
  await expect(page.locator('footer')).toHaveCount(0);
  await expect(page.getByRole('region', { name: copy.privateClub.account })).toContainText('ez5');
  await expect(page.getByRole('button', { name: copy.privateClub.exitDesktop, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: copy.desktop.callAdmin, exact: true }).click();
  await expect(page.getByText(copy.notifications.callAdminSent, { exact: true })).toBeVisible();
  await nav.getByRole('link', { name: copy.apps.title }).click();
  await expect(page).toHaveURL(/#\/games$/);
  await page.evaluate(() => {
    location.hash = '#/wallet';
  });
  await expect(page).toHaveURL(/#\/home$/);
  await page.getByRole('button', { name: copy.privateClub.adminSignIn, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: copy.privateClub.adminTitle });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(copy.lock.username, { exact: true })).toHaveValue('admin');
  await dialog.getByLabel(copy.lock.password, { exact: true }).fill('fixture-wrong-admin');
  await dialog.getByRole('button', { name: copy.privateClub.confirmAdminExit, exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByLabel(copy.lock.password, { exact: true })).toHaveValue('');
  await dialog.getByRole('button', { name: copy.common.cancel, exact: true }).click();
  await expect(page.getByRole('region', { name: copy.privateClub.account })).toContainText('ez5');
  const attempts = await page.evaluate(() => (window as any).__privateFixture);
  expect(attempts).toEqual([
    { command: 'sys_call_admin' },
    { command: 'sys_admin_desktop', username: 'admin', passwordWasSupplied: true },
  ]);
});

test('desktop exit PIN is separate, masked and only submits when exactly five digits', async ({ page }) => {
  await openPrivateFixture(page, 'ez5');
  await page.evaluate(() => {
    (window as any).__clubshellMock.registry.sys_admin_desktop = async (args: any) => {
      (window as any).__privateFixture.push({
        command: 'desktopPin', credentialsEmpty: args.username === '' && args.password === '',
        pinMatched: args.desktopPin === '01234',
      });
      throw { code: 'unauthorized', message: 'Fixture denied', details: { reason: 'invalidPin' } };
    };
  });
  await page.getByRole('button', { name: copy.privateClub.adminSignIn, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: copy.privateClub.adminTitle });
  await dialog.getByRole('button', { name: copy.privateClub.useDesktopPin, exact: true }).click();
  await expect(dialog.getByLabel(copy.lock.username, { exact: true })).toHaveCount(0);
  const pin = dialog.getByLabel(copy.privateClub.desktopPin, { exact: true });
  await expect(pin).toHaveAttribute('type', 'password');
  await pin.fill('0123');
  const confirm = dialog.getByRole('button', { name: copy.privateClub.confirmDesktopPin, exact: true });
  await expect(confirm).toBeDisabled();
  await pin.fill('01234');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(pin).toHaveValue('');
  expect(await page.evaluate(() => (window as any).__privateFixture)).toEqual([
    { command: 'desktopPin', credentialsEmpty: true, pinMatched: true },
  ]);
  await dialog.getByRole('button', { name: copy.privateClub.useAdminLogin, exact: true }).click();
  await expect(dialog.getByLabel(copy.lock.username, { exact: true })).toBeVisible();
});
test('authenticated admin attempts current session authorization and falls back to fresh credentials on denial', async ({ page }) => {
  await openPrivateFixture(page, 'admin');
  await expect(page.getByRole('region', { name: copy.privateClub.account })).toContainText('admin');
  await page.getByRole('button', { name: copy.privateClub.exitDesktop, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: copy.privateClub.adminTitle });
  await expect(dialog.getByRole('button', { name: copy.privateClub.confirmAdminExit, exact: true })).toBeDisabled();
  await expect(dialog.getByLabel(copy.lock.password, { exact: true })).toHaveValue('');
  expect(await page.evaluate(() => (window as any).__privateFixture)).toEqual([{ command: 'sys_admin_desktop', username: '', passwordWasSupplied: false, currentAdminSession: true }]);
});

test('account sign-out preserves ClubShell, and device status stays on login and Home after a connection loss', async ({
  page,
}) => {
  await openPrivateFixture(page, 'ez5');
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    const info = mock.registry.sys_pc_info;
    (window as any).__connectionPhase = 'online';
    mock.registry.sys_pc_info = async (args: any) => {
      const res = await info(args);
      return {
        ...res,
        pc: { ...res.pc, name: 'EZ5', number: 5 },
        network: { lanIpv4: '192.168.10.25', tailscaleIpv4: '100.81.22.5', adapters: [] },
        connectionStatus: (window as any).__connectionPhase,
      };
    };
    const logout = mock.registry.auth_logout;
    let fail = true;
    mock.registry.auth_logout = async (args: any) => {
      (window as any).__privateFixture.push({ command: 'auth_logout', reason: args.reason, verifiedPin: args.desktopPin === '01234' });
      if (args.desktopPin !== '01234') throw { code: 'unauthorized', message: 'Fixture PIN refused' };
      if (fail) {
        fail = false;
        throw { code: 'serverUnavailable', message: 'Synthetic server outage' };
      }
      (window as any).__connectionPhase = 'online';
      return logout(args);
    };
  });
  const status = page.getByTestId('pc-status-line');
  await expect(status).toContainText('EZ5', { timeout: 9000 });
  await expect(status).toContainText('192.168.10.25');
  await expect(status).toContainText('100.81.22.5');
  await expect(status).toContainText(copy.privateClub.connection.online);
  await page.evaluate(() => {
    (window as any).__connectionPhase = 'reconnecting';
  });
  await expect(status).toContainText(copy.privateClub.connection.reconnecting, { timeout: 9000 });
  await page.evaluate(() => {
    (window as any).__connectionPhase = 'offline';
  });
  await expect(status).toContainText(copy.privateClub.connection.offline, { timeout: 9000 });
  await page.getByRole('button', { name: copy.privateClub.signOut, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: copy.privateClub.signOutTitle });
  const pin = dialog.getByLabel(copy.privateClub.desktopPin, { exact: true });
  await expect(dialog.getByRole('button', { name: copy.privateClub.signOut, exact: true })).toBeDisabled();
  await pin.fill('00000');
  await dialog.getByRole('button', { name: copy.privateClub.signOut, exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
  await pin.fill('01234');
  await dialog.getByRole('button', { name: copy.privateClub.signOut, exact: true }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
  await pin.fill('01234');
  await dialog.getByRole('button', { name: copy.privateClub.signOut, exact: true }).click();
  await expect(page).toHaveURL(/#\/lock$/);
  await expect(page.getByLabel(copy.lock.username, { exact: true })).toBeVisible();
  await expect(status).toBeVisible();
  expect(await page.evaluate(() => (window as any).__privateFixture)).toEqual([
    { command: 'auth_logout', reason: 'user', verifiedPin: false },
    { command: 'auth_logout', reason: 'user', verifiedPin: true },
    { command: 'auth_logout', reason: 'user', verifiedPin: true },
  ]);
});

test('only per-PC password download policy remains on Home and Games; wrong proof does not toggle', async ({ page }) => {
  await openPrivateFixture(page, 'ez5');
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    let allowed=false;
    const calls=(window as any).__privateFixture;
    mock.registry.sys_download_policy = async () => ({allowGuestDownloads:allowed,effectiveAllowed:allowed});
    mock.registry.sys_set_download_policy = async (args:any) => {
      calls.push({command:'policy',allow:args.allowGuestDownloads,admin:args.username==='admin',accepted:args.password==='fixture-admin'});
      if(args.password!=='fixture-admin') throw {code:'unauthorized',message:'Fixture denied',details:{reason:'badCredentials'}};
      allowed=args.allowGuestDownloads;
      return {allowGuestDownloads:allowed,effectiveAllowed:allowed};
    };
    for(const key of Object.keys(mock.registry).filter(k=>k.startsWith('downloads_'))) {
      mock.registry[key] = async () => {calls.push({command:key});throw {code:'forbidden',message:'Disabled'}};
    }
  });
  await expect(page.getByRole('button',{name:copy.privateClub.download.button,exact:true})).toHaveCount(0);
  const toggle=page.getByRole('button',{name:copy.privateClub.guestDownloadButton,exact:true});
  await expect(toggle).toHaveCount(1);
  await toggle.click();
  const dialog=page.getByRole('dialog',{name:copy.privateClub.guestDownloadButton});
  await expect(dialog).toContainText(copy.privateClub.downloadBlocked);
  await expect(dialog.getByLabel(copy.privateClub.download.link,{exact:true})).toHaveCount(0);
  await dialog.getByLabel(copy.privateClub.download.password,{exact:true}).fill('fixture-wrong');
  await dialog.getByRole('button',{name:copy.privateClub.guestDownloadEnable,exact:true}).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog).toContainText(copy.privateClub.downloadBlocked);
  await expect(dialog.getByLabel(copy.privateClub.download.password,{exact:true})).toHaveValue('');
  await dialog.getByLabel(copy.privateClub.download.password,{exact:true}).fill('fixture-admin');
  await dialog.getByRole('button',{name:copy.privateClub.guestDownloadEnable,exact:true}).click();
  await expect(dialog).toContainText(copy.privateClub.downloadAllowed);
  await dialog.getByRole('contentinfo').getByRole('button',{name:copy.common.close,exact:true}).click();
  await page.getByRole('navigation',{name:copy.common.menu}).getByRole('link',{name:copy.apps.title}).click();
  await expect(page).toHaveURL(/#\/games$/);
  await expect(toggle).toHaveCount(1);
  await expect(page.getByRole('button',{name:copy.privateClub.download.button,exact:true})).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__privateFixture)).toEqual([
    {command:'policy',allow:true,admin:true,accepted:false},{command:'policy',allow:true,admin:true,accepted:true},
  ]);
});

test('Russian-only UI ignores old device and pushed locales and has no language selectors', async ({ page }) => {
  await page.goto('/#/lock');
  await expect(page.locator('html')).toHaveAttribute('lang','ru');
  await expect(page.getByRole('group',{name:copy.lock.language})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'English'})).toHaveCount(0);
  await openPrivateFixture(page,'ez5');
  await page.evaluate(async()=>{
    const {useSettingsStore}=await import('/src/store/settings.ts');
    const mock=(window as any).__clubshellMock;
    const original=mock.registry.settings_get;
    mock.registry.settings_get=async(args:any)=>({...await original(args),locale:'en'});
    const store=useSettingsStore.getState();
    await store.load();
    await store.applyPushed({...useSettingsStore.getState().settings,locale:'uz'});
    await store.applyLocale('en');
  });
  await expect(page.locator('html')).toHaveAttribute('lang','ru');
  await expect(page.getByRole('link',{name:copy.desktop.nav.home})).toBeVisible();
  await expect(page.getByRole('link',{name:copy.apps.title})).toBeVisible();
  await expect(page.getByRole('button',{name:/^English$/})).toHaveCount(0);
  await page.getByRole('button',{name:new RegExp(copy.desktop.volume)}).first().click();
  await expect(page.getByRole('listbox',{name:copy.desktop.language})).toHaveCount(0);
  await expect(page.getByRole('option',{name:'English'})).toHaveCount(0);
});

test('private release consent: defer, download, then separate installation readiness', async ({ page }) => {
  await page.goto('/#/lock');
  await page.waitForFunction(() => Boolean((window as any).__clubshellMock));
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    const offer = { releaseId: 'a'.repeat(64), version: '1.0.48', size: 75 * 1048576, phase: 'download' };
    const fixture = { offer: { ...offer } as typeof offer | null, actions: [] as string[] };
    (window as any).__releaseFixture = { fixture, offer };
    mock.registry.private_update_prompt = () => ({ offer: fixture.offer });
    mock.registry.private_update_decide = ({ releaseId, action }: any) => {
      if (releaseId !== fixture.offer?.releaseId) throw new Error('stale');
      fixture.actions.push(action);
      fixture.offer = action === 'download' ? { ...offer, phase: 'install' } : null;
      return { ok: true };
    };
  });
  const download = page.getByRole('dialog', { name: 'Доступно обновление' });
  await expect(download).toBeVisible({ timeout: 15000 });
  await download.getByRole('button', { name: 'Отложить на 30 мин' }).click();
  await expect(download).not.toBeVisible();
  await page.evaluate(() => {
    const { fixture, offer } = (window as any).__releaseFixture;
    fixture.offer = { ...offer };
  });
  await expect(download).toBeVisible({ timeout: 15000 });
  await download.getByRole('button', { name: 'Загрузить' }).click();
  const install = page.getByRole('dialog', { name: 'Обновление готово' });
  await expect(install).toBeVisible({ timeout: 15000 });
  await install.getByRole('button', { name: 'Установить сейчас' }).click();
  await expect(install).not.toBeVisible();
  expect(await page.evaluate(() => (window as any).__releaseFixture.fixture.actions)).toEqual([
    'defer', 'download', 'install',
  ]);
});
test('Shadcn shell appearance can change locally without modifying club policy', async ({page}) => {
  await page.goto('/#/lock');
  await expect(page.locator('html')).toHaveAttribute('data-ezhub-appearance','dark');
  const light=page.getByRole('button',{name:'Включить светлую тему',exact:true});
  await expect(light).toBeVisible();
  await light.click();
  await expect(page.locator('html')).toHaveAttribute('data-ezhub-appearance','light');
  await expect(page.getByRole('button',{name:'Включить тёмную тему',exact:true})).toBeVisible();
  expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim())).toBe('255 255 255');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-ezhub-appearance','light');
  await openPrivateFixture(page,'ez5');
  await expect(page.locator('html')).toHaveAttribute('data-ezhub-appearance','light');
  await expect(page.getByRole('button',{name:'Включить тёмную тему',exact:true})).toBeVisible();
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    const original = mock.registry.settings_set;
    (window as any).__themePolicyWrites = 0;
    mock.registry.settings_set = (...args:any[]) => {
      (window as any).__themePolicyWrites++;
      return original(...args);
    };
  });
  await page.getByRole('button',{name:'Включить тёмную тему',exact:true}).click();
  expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--c-bg').trim())).toBe('10 10 10');
  expect(await page.evaluate(()=>(window as any).__themePolicyWrites)).toBe(0);
  await page.getByRole('link',{name:copy.apps.title,exact:true}).click();
  await expect(page.locator('.ez-launch-card').first()).toBeVisible();
  await page.emulateMedia({reducedMotion:'reduce'});
  expect(await page.locator('.ez-launch-grid > [role="listitem"]').first().evaluate(el=>getComputedStyle(el).animationName)).toBe('none');
});

test('verified update waits for one Windows approval and never starts a duplicate helper', async ({ page }) => {
  await page.goto('/#/lock');
  await page.waitForFunction(() => Boolean((window as any).__clubshellMock));
  await page.evaluate(() => {
    const mock = (window as any).__clubshellMock;
    const fixture = { calls: 0, offer: { releaseId: 'a'.repeat(64), version: '1.0.52', phase: 'install', size: 75 * 1048576 }, reject: null as null | ((e: Error) => void) };
    (window as any).__oneApproval = fixture;
    mock.registry.private_update_prompt = () => ({ offer: fixture.offer });
    mock.registry.private_update_decide = ({action}: any) => {
      if (action !== 'install') throw new Error('unexpected action');
      fixture.calls++;
      fixture.offer.phase = 'waiting';
      return new Promise((_resolve, reject) => { fixture.reject = reject; });
    };
  });
  const dialog = page.getByRole('dialog', { name: 'Обновление готово' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Игры должны быть закрыты');
  await dialog.getByRole('button', { name: 'Установить сейчас' }).click();
  const status = page.getByTestId('private-update-installing');
  await expect(status).toBeVisible();
  await expect(status).toContainText('После подтверждения Windows установка начнётся автоматически');
  await expect(page.getByRole('button', { name: 'Открыть установщик' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Установить сейчас' })).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__oneApproval.calls)).toBe(1);
  await page.evaluate(() => (window as any).__oneApproval.reject(new Error('UAC cancelled')));
  await expect(status).not.toBeVisible();
  await expect(page.getByRole('button', { name: 'Установить сейчас' })).toBeEnabled();
  await expect(page.getByRole('alert')).toBeVisible();
});
