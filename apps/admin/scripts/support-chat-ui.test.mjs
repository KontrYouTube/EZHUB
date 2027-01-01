import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const fromPlaywright = createRequire(require.resolve('@playwright/test/package.json'));
const { chromium } = process.env.PLAYWRIGHT_MODULE
  ? require(process.env.PLAYWRIGHT_MODULE) : fromPlaywright('playwright');
const dist = resolve(process.env.ADMIN_DIST_PATH || fileURLToPath(new URL('../../../artifacts/cloudflare-admin/', import.meta.url)));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname;
  const target = resolve(dist, path === '/' ? 'index.html' : path.slice(1));
  try {
    if (!target.startsWith(dist + sep)) throw new Error('invalid path');
    res.writeHead(200, { 'Content-Type': mime[extname(target)] ?? 'application/octet-stream' });
    res.end(await readFile(target));
  } catch {
    if (!res.headersSent) res.writeHead(404);
    res.end();
  }
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const apiHost = 'admin-readiness-fixture.example.test';
const at = () => new Date().toISOString();
const guest = (text) => ({ id: randomUUID(), direction: 'guest', text, at: at() });
const staff = { id: randomUUID(), name: 'fixture-cashier', role: 'cashier', active: true };
const firstMessage = guest('<img src=x onerror="window.fixtureExecuted=true">');
const oldMessage = guest('Synthetic EZ2 old session');
const makeThread = (number, message, pcId = randomUUID()) =>
  ({ id: randomUUID(), pcId, number, latestAt: at(), unreadCount: 1, messages: [message] });
const first = makeThread(1, firstMessage);
const second = makeThread(2, oldMessage);
let threads = [first, second], revoked = false, inboxRequests = 0, seenRequests = 0, failedOnce = false;
const sends = [];
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.PRIVATE_CHROMIUM,
    headless: true,
    args: ['--disable-background-networking', '--disable-component-update', '--no-first-run', ...(process.env.PRIVATE_CHROMIUM ? ['--headless=new'] : [])],
    ...(process.env.PRIVATE_CHROMIUM ? { ignoreDefaultArgs: ['--headless=old'] } : {}),
  });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  // The only API origin is intercepted and served from synthetic in-process fixtures.
  await page.route('**/*', async route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin === origin) return route.continue();
    if (url.hostname !== apiHost || !url.pathname.startsWith('/api/v1/admin/')) return route.abort('blockedbyclient');
    const path = url.pathname, method = req.method();
    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'cache-control': 'no-store',
    };
    const reply = (json, status = 200) => status === 204
      ? route.fulfill({ status, headers, body: '' })
      : route.fulfill({ json, status, headers });
    if (method === 'OPTIONS') return reply(null, 204);
    if (path.endsWith('/private-bootstrap')) return reply({ required: false });
    if (path.endsWith('/private-login')) return reply({ token: 'fixture-token', staff, shift: null });
    if (path.endsWith('/me')) return reply({ staff, shift: null });
    if (path.endsWith('/club')) return reply({
      branding: { clubName: 'EZHUB', accent: '#9ADFFF', wallpaperUrl: null, logoUrl: null },
      features: { callAdmin: true, lockScreenPower: false },
      homeCustomization: true,
    });
    if (path.endsWith('/overview')) return reply({ seats: [], calls: [], club: { free: 0, total: 0 } });
    if (path.endsWith('/pcs')) return reply({ items: [], zones: [] });
    if (path.endsWith('/private-accounts') || path.endsWith('/private-events') || path.endsWith('/download-requests'))
      return reply({ items: [] });
    if (path.endsWith('/support-chat') || path.includes('/support-chat/')) {
      assert.equal((await req.allHeaders()).authorization ?? req.headers().authorization, 'Bearer fixture-token', method+' '+path+' revoked='+revoked+' inbox='+inboxRequests+' sends='+sends.length+' header fields '+Object.keys(await req.allHeaders()).join(','));
      if (revoked) return reply({ error: { code: 'unauthorized' } }, 401);
      if (path.endsWith('/support-chat')) {
        inboxRequests++;
        return reply({ threads: threads.map(({ messages, ...thread }) => thread) });
      }
      const [, threadId, action] = /\/support-chat\/([^/]+)(?:\/([^/]+))?$/.exec(path);
      const thread = threads.find(t => t.id === threadId);
      if (!thread) return reply({ error: { code: 'notFound' } }, 404);
      if (action === 'seen') {
        seenRequests++;
        const { throughId } = req.postDataJSON();
        assert.ok(thread.messages.some(m => m.id === throughId && m.direction === 'guest'));
        thread.unreadCount = 0;
        return reply(null, 204);
      }
      if (method === 'POST') {
        const message = req.postDataJSON();
        assert.deepEqual(Object.keys(message).sort(), ['id', 'text']);
        sends.push(message);
        if (!failedOnce) {
          failedOnce = true;
          return reply({ error: { code: 'unavailable' } }, 503);
        }
        assert.deepEqual(message, sends[0], 'uncertain retry must carry the same text and UUID');
        thread.messages.push({ ...message, direction: 'staff', at: at() });
      }
      const { id, pcId, number, messages } = thread;
      return reply({ id, pcId, number, messages });
    }
    return reply({});
  });

  await page.goto(origin + '/#/support-chat');
  await page.getByLabel('Пароль администратора', { exact: true }).waitFor();
  assert.equal(inboxRequests, 0, 'no chat poll before login');
  await page.getByLabel('Пароль администратора', { exact: true }).fill('fixture-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('heading', { name: 'Чаты с гостями', exact: true }).waitFor();
  await page.getByRole('button', { name: /Чаты с гостями, непрочитано: 2/ }).waitFor();
  await page.getByText('Новое сообщение от гостя', { exact: true }).first().waitFor();
  const nav = page.getByRole('navigation', { name: 'Диалоги по ПК' });
  await nav.getByRole('button', { name: /EZ1/ }).click();
  const log = page.getByRole('log', { name: 'Сообщения' });
  await log.getByText(firstMessage.text, { exact: true }).waitFor();
  assert.equal(await log.locator('img').count(), 0, 'guest content is text, never HTML');
  assert.equal(await page.evaluate(() => window.fixtureExecuted), undefined);
  await page.waitForFunction(() => document.querySelector('button[aria-label="Чаты с гостями, непрочитано: 1"]'));
  assert.ok(seenRequests >= 1);

  const draft = page.getByLabel('Ответ гостю');
  await draft.fill('Synthetic staff reply');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Повторить отправку', exact: true }).click();
  await log.getByText('Synthetic staff reply', { exact: true }).waitFor();
  assert.equal(sends.length, 2);
  assert.equal(await draft.inputValue(), '');

  await nav.getByRole('button', { name: /EZ2/ }).click();
  await log.getByText(oldMessage.text, { exact: true }).waitFor();
  assert.equal(await log.getByText(firstMessage.text, { exact: true }).count(), 0);
  await draft.fill('Unsaved old-session draft');
  threads = [first, makeThread(2, guest('Synthetic new EZ2 session'), second.pcId)];
  await page.getByText('Выберите текущий диалог для ответа.', { exact: true }).waitFor();
  await nav.getByRole('button', { name: /EZ2/ }).click();
  await log.getByText('Synthetic new EZ2 session', { exact: true }).waitFor();
  assert.equal(await draft.inputValue(), '', 'new exact session never inherits old text');
  assert.equal(await page.getByText(oldMessage.text, { exact: true }).count(), 0);
  const storage = await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage));
  for (const text of [firstMessage.text, oldMessage.text, 'Synthetic staff reply', 'Unsaved old-session draft'])
    assert.equal(storage.includes(text), false, 'chat content stays out of persistent browser storage');

  revoked = true;
  await page.getByLabel('Пароль администратора', { exact: true }).waitFor();
  assert.equal(await page.getByText('Synthetic new EZ2 session', { exact: true }).count(), 0);
  console.log('PASS: private cashier chat inbox notifications, exact EZ routes, escaped text, seen, same-ID retry, session isolation and revoked login cleanup');
} finally {
  await browser?.close();
  server.close();
}
