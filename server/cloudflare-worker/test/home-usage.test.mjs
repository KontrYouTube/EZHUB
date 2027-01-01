import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';

test('home usage counts observed launches, confirmed running time and excludes gaps, admins and foreign sessions',async()=>{
 const compiled=await build({stdin:{contents:`import {recordHomeUsage} from './src/home-usage.ts';
 export default {async fetch(req,env){const b=await req.json();await recordHomeUsage(env,b.device,b.session,b.data,b.at);return new Response('ok')}};`,resolveDir:process.cwd()},bundle:true,write:false,format:'esm',platform:'neutral',target:'es2022',external:['cloudflare:workers']});
 const m=new Miniflare(convertV4MiniflareOptions({workers:[{name:'usage',script:compiled.outputFiles[0].text,modules:true,compatibilityDate:'2026-12-25',bindings:{MODE:'local'},d1Databases:{DB:randomUUID()}}]}));
 try{
  const db=await m.getD1Database('DB','usage');
  for(const p of readFileSync('migrations/0007_home_usage.sql','utf8').split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(p).run();
  for(const p of readFileSync('migrations/0015_club_usage_pc.sql','utf8').split(';').map(s=>s.trim()).filter(Boolean))await db.prepare(p).run();
  await db.prepare('CREATE TABLE game_catalog(id TEXT PRIMARY KEY,game_json TEXT NOT NULL)').run();
  const game=randomUUID(),pc=randomUUID(),sid=randomUUID(),app='f5110100-7e6f-4b69-9010-000000000004';
  await db.prepare('INSERT INTO game_catalog VALUES(?,?)').bind(game,JSON.stringify({title:'Test game'})).run();
  const at=Date.parse('2026-12-26T23:59:55Z'), startedAt=new Date(at-2000).toISOString();
  const worker=await m.getWorker('usage');
  const beat=async(ms,apps=true,games=false,session=sid,admin=0)=> {
    const b={device:{approved:1,id:pc},session:{id:sid,private_admin:admin},data:{currentSessionId:session,runningApps:apps?[{appId:app,title:'Spoofed title',startedAt}]:[],runningGames:games?[{gameId:game,startedAt}]:[]},at:new Date(at+ms).toISOString()};
    const res=await worker.fetch('http://localhost',{method:'POST',body:JSON.stringify(b)});assert.equal(res.status,200,await res.text());
  };
  await beat(0,true,true,randomUUID());await beat(0,true,true,sid,1); // neither belongs to a player session
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM home_usage_pc_daily').first()).n,0);
  await beat(0,true,true);await beat(10_000,true,true); // split at midnight
  await beat(10_000,true,true); // replay cannot increment time or launches
  await beat(40_000,true,true); // long disconnected interval not counted
  await beat(45_000,false,false); // closed
  await beat(50_000,true,false); // old launch identity seen again, no invented time
  await beat(55_000,true,false);
  const rows=(await db.prepare('SELECT day,kind,title,launches,duration_ms FROM home_usage_pc_daily ORDER BY kind,day').all()).results;
  assert.equal((await db.prepare('SELECT COUNT(DISTINCT pc_id) n FROM home_usage_pc_daily').first()).n,1);
  assert.equal((await db.prepare('SELECT COUNT(*) n FROM home_usage_daily').first()).n,0);
  assert.deepEqual(rows,[
    {day:'2026-12-26',kind:'app',title:'Google Chrome',launches:1,duration_ms:5000},
    {day:'2026-12-27',kind:'app',title:'Google Chrome',launches:0,duration_ms:10000},
    {day:'2026-12-26',kind:'game',title:'Test game',launches:1,duration_ms:5000},
    {day:'2026-12-27',kind:'game',title:'Test game',launches:0,duration_ms:5000},
  ]);
  const pc2=randomUUID(),sid2=randomUUID(),localGame=randomUUID();
  const b={device:{approved:1,id:pc2},session:{id:sid2,private_admin:0},data:{currentSessionId:sid2,runningApps:[],runningGames:[],clubRunningGames:[{appId:localGame,title:'Verified Steam game',startedAt}]},at:new Date(at+60_000).toISOString()};
  const response=await worker.fetch('http://localhost',{method:'POST',body:JSON.stringify(b)});assert.equal(response.status,200,await response.text());
  assert.deepEqual(await db.prepare('SELECT kind,title,launches FROM home_usage_pc_daily WHERE pc_id=?').bind(pc2).all().then(r=>r.results),[{kind:'game',title:'Verified Steam game',launches:1}]);
  assert.equal((await db.prepare('SELECT COUNT(DISTINCT pc_id) n FROM home_usage_pc_daily').first()).n,2);
 }finally{await m.dispose()}
});
