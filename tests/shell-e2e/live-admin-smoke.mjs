import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';

const password = process.env.EZHUB_SMOKE_PASSWORD;
if (!password) throw new Error('Set EZHUB_SMOKE_PASSWORD to the local fixture password.');
const output = resolve('../ezhub-verification');
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ channel: 'msedge' });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const base = process.env.EZHUB_SMOKE_URL || 'http://127.0.0.1:18788';
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw new Error('Smoke test must target isolated localhost.');
  assert.equal((await page.request.get(base + '/platform.html')).status(), 404);
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Пароль администратора').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('heading', { name: 'Обзор клуба' }).waitFor();
  await page.getByText('Сервер на связи', { exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Последние события' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ezhubTheme), 'dark');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.ez-inset')).backgroundColor), 'rgb(10, 10, 10)');

  const routes = [
    ['#/hall','Зал и устройства'], ['#/calls','Вызовы администратора'],
    ['#/clients','Настройки пользователей'], ['#/events','Журнал событий'],
    ['#/enrollment','История ключей'], ['#/updates','Обновления ClubShell'],
    ['#/interface','Интерфейс и логотипы'], ['#/catalog','Каталог приложений и игр'],
    ['#/control','Политики Windows'], ['#/reports','Статистика'],
  ];
  for (const [route, title] of routes) {
    await page.evaluate(hash => { location.hash = hash; }, route);
    await page.getByRole('heading', { name: title, exact: true }).first().waitFor({ timeout: 8000 });
    console.log('OK ' + route);
  }
  const layouts = [{width:820,height:1024},{width:390,height:844}];
  for (const viewport of layouts) {
    await page.setViewportSize(viewport);
    for (const [route, title] of routes) {
      await page.evaluate(hash => { location.hash = hash; }, route);
      await page.getByRole('heading', { name: title, exact: true }).first().waitFor({ timeout: 8000 });
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= viewport.width, route + ' overflows at ' + viewport.width + ' pixels (' + width + ')');
    }
    console.log('OK all routes fit at ' + viewport.width + ' px');
  }
  await page.setViewportSize({ width:1440, height:1000 });
  await page.evaluate(() => { location.hash = '#/map'; });
  await page.getByRole('heading', { name: 'Обзор клуба' }).waitFor();
  await page.getByRole('button', { name:'Включить светлую тему' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ezhubTheme), 'light');
  await page.reload();
  await page.getByRole('heading', { name: 'Обзор клуба' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ezhubTheme), 'light');
  await page.getByRole('button', { name:'Включить тёмную тему' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ezhubTheme), 'dark');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name:'Переключить боковое меню' }).click();
  await page.getByRole('dialog', { name:'Разделы' }).waitFor();

  await page.keyboard.press('Escape');
  const apiCache = await page.evaluate(async () => {
    const keys = await Promise.all((await caches.keys()).map(async name => (await caches.open(name)).keys()));
    return keys.flat().some(request =>
      new URL(request.url).pathname.startsWith('/api/') || request.headers.has('Authorization'));
  });
  assert.equal(apiCache, false);
  assert.deepEqual(errors, []);
  console.log('OK authenticated navigation, theme, mobile keyboard navigation and PWA cache exclusion.');
} finally {
  await browser.close();
}
