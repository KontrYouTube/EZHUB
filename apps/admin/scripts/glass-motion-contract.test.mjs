import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=(f)=>readFileSync(new URL('../src/'+f,import.meta.url),'utf8');
test('approved design tokens and motion preserve accessible theme support',()=>{
 const css=read('ezhub/theme.css');
 assert.match(css,/--ez-background:\s*242 244 246/);
 assert.match(css,/--ez-background:\s*3 3 3/);
 assert.match(css,/ez-wallpaper-drift\s+12s/);
 assert.match(css,/prefers-reduced-motion: reduce/);
 assert.match(css,/\.ez-ambient-wallpaper/);
 assert.match(css,/backdrop-filter:\s*blur\(22px\)/);
});
test('the usage chart remains category-based and uses a line, not synthetic time series',()=>{
 const source=read('HomeStatsPage.tsx');
 assert.match(source,/<LineChart accessibilityLayer data=\{chartRows\}/);
 assert.match(source,/<Line dataKey="value"/);
 assert.doesNotMatch(source,/<BarChart|<Bar dataKey/);
 assert.match(source,/animationDuration=\{700\}/);
 assert.match(source,/item.durationMs \/ 3600000 : item.launches/);
 assert.match(source,/homeStatsApi\.usage\(days,pcId\)/);
 assert.match(source,/className="ez-chart-ranking/);
});
