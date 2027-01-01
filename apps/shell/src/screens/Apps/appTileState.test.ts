import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appBlockedReasonKey, appTileState } from './appTileState.ts';

test('private apps with no detected executable cannot be launched', () => {
  assert.equal(appTileState({ exePath: '', allowed: true }), 'missing');
});
test('installed apps are still subject to the existing policy', () => {
  assert.equal(appTileState({ exePath: 'C:\\Games\\steam.exe', allowed: false }), 'blocked');
  assert.equal(appTileState({ exePath: 'C:\\Games\\steam.exe', allowed: true }), 'ready');
});

test('blocked label distinguishes approval, malformed shortcut, and policy while preserving old fallback', () => {
  assert.equal(appBlockedReasonKey('localApprovalRequired'), 'apps.localApprovalRequired');
  assert.equal(appBlockedReasonKey('untrustedShortcut'), 'apps.untrustedShortcut');
  assert.equal(appBlockedReasonKey('unsafeInstall'), 'apps.unsafeInstall');
  assert.equal(appBlockedReasonKey('protectedInstallRequired'), 'apps.protectedInstallRequired');
  assert.equal(appBlockedReasonKey('clubPolicy'), 'apps.notAllowed');
  assert.equal(appBlockedReasonKey('unknown'), 'apps.notAllowed');
  assert.equal(appBlockedReasonKey(undefined), 'apps.notAllowed');
});
