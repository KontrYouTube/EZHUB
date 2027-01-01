import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('guest HUD never mounts support chat, but keeps launch and local controls',()=>{
 const hud=readFileSync(new URL('./HudBars.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(hud,/SupportChatButton/);
 assert.match(hud,/<GuestDownloadPolicyButton/);
 assert.match(hud,/<SignOutButton/);
});
