import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../src/'+p,import.meta.url),'utf8');
test('route-local entrance keeps existing keyed page boundary',()=>{
 const frame=read('PrivateConsoleFrame.tsx'),css=read('ezhub/theme.css');
 assert.match(frame,/key=\{current\}[^>]*data-ez-route=\{current\}/);
 assert.match(css,/@keyframes ez-route-arrive/);
 assert.match(css,/animation:\s*ez-route-arrive\s+420ms[^;]*backwards/);
});
test('initial device loading shows placeholders and never labels unknown devices as unregistered',()=>{
 const desk=read('PrivateDesk.tsx');
 assert.match(desk,/!overview&&!error\?<div role="status" aria-label="Загрузка компьютеров"/);
 assert.match(desk,/seats\.map\(n=>\s*<Skeleton key=\{n\}/);
 assert.match(desk,/data-ez-motion-tile/);
 assert.match(read('ezhub/Overview.tsx'),/data-ez-motion-value/);
});
test('card entrance uses bounded stagger, skeleton shimmer, and honours reduced motion',()=>{
 const css=read('ezhub/theme.css');
 assert.match(css,/@keyframes ez-tile-arrive/);
 assert.match(css,/animation:\s*ez-tile-arrive\s+460ms[^;]*backwards/);
 assert.match(css,/:nth-child\(n\+5\)[^\{]*\{[^}]*animation-delay:\s*176ms/);
 assert.match(css,/@keyframes ez-skeleton-sheen/);
 assert.match(css,/@media \(prefers-reduced-motion: reduce\)[\s\S]*?ez-skeleton-sheen|@media \(prefers-reduced-motion: reduce\)[\s\S]*?\[data-slot='skeleton'\]::after[^}]*animation:\s*none/);
});
