import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const copy = JSON.parse(readFileSync(new URL('../../apps/shell/src/i18n/ru.json', import.meta.url), 'utf8'));
const browser = await chromium.launch({ executablePath: process.env.PRIVATE_CHROMIUM, headless: true });
try {
  const page = await browser.newPage({ viewport: {width: 1366, height: 768} });
  await page.goto(process.env.MIC_TEST_URL || 'http://127.0.0.1:1469/#/lock');
  await page.getByLabel(copy.lock.username, {exact:true}).waitFor();
  await page.evaluate(async () => {
    const mock = window.__clubshellMock;
    const data = await import('/src/mocks/data.ts');
    const user = {...structuredClone(data.USER), username:'ez5', displayName:'ez5', role:'member'};
    const session = {...structuredClone(data.SESSION), userId:user.id, secondsLeft:-1, endsAt:null, isPrepaid:false};
    mock.registry.auth_login = async () => {
      mock.state.user = user;
      mock.state.session = session;
      return {user, session, expiresAt:new Date(Date.now()+3600000).toISOString(), mode:'online'};
    };
  });
  await page.getByLabel(copy.lock.username, {exact:true}).fill('ez5');
  await page.getByLabel(copy.lock.password, {exact:true}).fill('fixture-player');
  await page.getByRole('button',{name:copy.lock.login,exact:true}).click();
  await page.waitForURL('**/#/home');
  const region = page.getByRole('region',{name:copy.microphone.title,exact:true});
  const headset = region.getByRole('radio',{name:/Headset microphone/});
  await headset.click();
  await region.getByRole('radio',{name:/Headset microphone/,checked:true}).waitFor({timeout:10000});
  const slider = region.getByRole('slider',{name:copy.microphone.gain});
  await slider.fill('43');
  await region.getByRole('button',{name:copy.microphone.apply}).click();
  await region.getByRole('button',{name:copy.microphone.apply}).waitFor();
  await page.waitForFunction(async () => {
    const state = await window.__clubshellMock.registry.pc_microphones({});
    return state.devices.find(d=>d.id==='mock-mic-2').level===43;
  });
  const toggle = region.getByRole('switch',{name:copy.microphone.mute});
  await toggle.click();
  await page.waitForFunction(async()=> {
    const state = await window.__clubshellMock.registry.pc_microphones({});
    return state.devices.find(d=>d.id==='mock-mic-2').muted===true;
  });
  // Simulates a PC that has no capture endpoint. Refresh shows a clear message and no gain controls.
  await page.evaluate(() => { window.__clubshellMock.registry.pc_microphones = async () => ({devices:[], canSwitch:false}); });
  await region.getByRole('button',{name:copy.pcSettings.refresh}).click();
  await region.getByText(copy.microphone.none,{exact:true}).waitFor();
  assert.equal(await slider.count(),0);
  console.log('PASS: Home microphone selection, gain, mute and no-device refresh via shell mock/native contract');
} finally { await browser.close(); }
