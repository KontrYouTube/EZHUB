import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../src/'+p,import.meta.url),'utf8');
test('private page and owner pages share a responsive 12-column rhythm',()=>{
 const css=read('ezhub/theme.css');
 assert.match(read('PrivateDesk.tsx'),/data-ez-content-grid/);
 assert.match(read('pages/ownerKit.tsx'),/data-ez-owner-grid/);
 assert.match(css,/grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\)/);
 assert.match(css,/--ez-grid-gap:/);
 assert.match(css,/\.ez-page h1[^}]*font-size:\s*clamp\(26px,[^,]+,\s*36px\)/);
});
test('the existing animated wallpaper becomes clearly visible across the whole viewport',()=>{
 const css=read('ezhub/theme.css');
 assert.match(css,/--ez-wall-opacity:\s*\.92/);
 assert.match(css,/--ez-wall-opacity:\s*\.94/);
 assert.match(css,/scale\(1\.07\)/);
 assert.match(css,/\.ez-ambient::after/);
 assert.match(css,/animation:\s*ez-light-sweep\s+16s/);
});
test('translucent glass and light have distinct depth, with accessible fallbacks',()=>{
 const css=read('ezhub/theme.css');
 assert.match(css,/--ez-glass-alpha:\s*\.66/);
 assert.match(css,/--ez-glass-raised-alpha:/);
 assert.match(css,/--ez-glass-shell-alpha:/);
 assert.match(css,/linear-gradient\(145deg,/);
 assert.match(css,/\[data-paused='true'\]::after/);
 assert.match(css,/prefers-reduced-motion: reduce[\s\S]*?\.ez-ambient::after[^}]*animation:\s*none/);
 assert.match(css,/html\[data-lite\] [^{]*\.ez-ambient::after[^}]*animation:\s*none/);
});
