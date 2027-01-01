import test from 'node:test';
import assert from 'node:assert/strict';
import {logTimestamp,formatLogTime,newestFirst} from '../src/logDates.ts';

test('SQLite UTC and offset ISO timestamps represent the same instant',()=>{
 const expected=Date.parse('2026-12-26T18:00:12Z');
 assert.equal(logTimestamp('2026-12-26 18:00:12'),expected);
 assert.equal(logTimestamp('2026-12-26T23:00:12+05:00'),expected);
 assert.equal(logTimestamp('2026-12-26T18:00:12.000Z'),expected);
 assert.equal(formatLogTime('2026-12-26 18:00:12'),formatLogTime('2026-12-26T23:00:12+05:00'));
 assert.match(formatLogTime('2026-12-26 20:00:12'),/27\.12\.2026.*01:00:12/);
 assert.equal(formatLogTime('not a date'),'—');
});
test('newest first sorts chronologically, handles stable ties, leaves invalid rows last and does not mutate',()=>{
 const rows=[{id:'a',at:'2026-12-26T21:00:00+05:00'},{id:'b',at:'2026-12-26 19:00:00'},{id:'z',at:'2026-12-26T19:00:00Z'},{id:'invalid',at:'oops'},{id:'c',at:'2026-12-26T20:00:00Z'}];
 assert.deepEqual(newestFirst(rows,r=>r.at).map(x=>x.id),['c','z','b','a','invalid']);
 assert.deepEqual(rows.map(x=>x.id),['a','b','z','invalid','c']);
});
