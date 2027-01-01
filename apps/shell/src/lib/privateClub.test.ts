import assert from 'node:assert/strict';
import { test } from 'node:test';
import { privateNavItems, adminDesktopLabelKey, isPrivateSessionReady } from './privateClub.ts';

test('the only player tabs are Home and Games, in that order', () => {
  assert.deepEqual(privateNavItems.map(({ key, to }) => [key, to]), [['home', '/home'], ['games', '/games']]);
});

test('only a validated administrator role gets the desktop label', () => {
  assert.equal(adminDesktopLabelKey('admin'), 'privateClub.exitDesktop');
  for (const role of ['guest', 'member', 'vip', 'staff', 'unknown', null]) {
    assert.equal(adminDesktopLabelKey(role), 'privateClub.adminSignIn');
  }
});

test('successful login can show the shell only with a ready, unlocked active session', () => {
  assert.equal(isPrivateSessionReady(true, true, false, true), true);
  assert.equal(isPrivateSessionReady(false, true, false, true), false);
  assert.equal(isPrivateSessionReady(true, false, false, true), false);
  assert.equal(isPrivateSessionReady(true, true, true, true), false);
  assert.equal(isPrivateSessionReady(true, true, false, false), false);
});
test('footer shows installed version, not offered version, and identifies mismatched components', async () => {
  const { formatInstalledVersion } = await import('./privateClub.ts');
  assert.equal(formatInstalledVersion('1.0.49', '1.0.49'), 'v1.0.49');
  assert.equal(formatInstalledVersion('1.0.49', '1.0.48'), 'v1.0.48 / Agent 1.0.49');
  assert.equal(formatInstalledVersion(undefined, undefined), '-');
});
