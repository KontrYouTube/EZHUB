import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';

const paths=['migrations','migrations-production'];
const migration=dir=>readdirSync(dir).filter(x=>x.endsWith('.sql')).sort();
const sql=(dir,file)=>readFileSync(dir+'/'+file,'utf8');
const split=s=>s.split(/;\s*(?:\n|$)/).map(x=>x.trim()).filter(Boolean);

test('support chat migrations are identical',()=>{
  assert.equal(sql(paths[0],'0020_support_chat.sql'),sql(paths[1],'0022_support_chat.sql'));
});

for(const dir of paths) test('actual local D1 support chat migration, session privacy and purging: '+dir,{timeout:120000},async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({workers:[{name:'fixture',modules:true,
    script:'export default {fetch(){return new Response(null,{status:404})}}',compatibilityDate:'2026-12-25',
    d1Databases:{DB:'fixture'}}]}));
  try {
    const db=await mf.getD1Database('DB','fixture');
    const run=(q,...args)=>db.prepare(q).bind(...args).run();
    const rows=async(q,...args)=>(await db.prepare(q).bind(...args).all()).results;
    const name=dir==='migrations'?'0020_support_chat.sql':'0022_support_chat.sql';
    const files=migration(dir).filter(file=>file<=name);
    assert.equal(files.at(-1),name);
    const apply=file=>db.batch(split(sql(dir,file)).map(s=>db.prepare(s)));
    for(const file of files.slice(0,-1))await apply(file);
    const now=()=>new Date().toISOString();
    for(const n of [1,2,3]){
      await run('INSERT INTO devices(id,hwid,machine_name,number,approved,signing_secret,credentials_version) VALUES(?,?,?,?,1,?,1)','pc'+n,'hw'+n,'fixture'+n,n,'synthetic');
      await run("INSERT INTO users(id,username,role,display_name,password_hash) VALUES(?,?,'member',?,'hash')",'u'+n,'fixture.u'+n,'Fixture'+n);
    }
    await run("INSERT INTO sessions(id,pc_id,user_id,started_at) VALUES('s1','pc1','u1',?),('s2','pc2','u2',?)",now(),now());
    await run("INSERT INTO sessions(id,pc_id,user_id,started_at,ended_at) VALUES('history','pc3','u3',?,?)",now(),now());
    await run("INSERT INTO device_commands(id,pc_id,connection_epoch,kind,issued_at,expires_at) VALUES('generic','pc1','epoch','message',?,?)",now(),new Date(Date.now()+60000).toISOString());
    const inherited=['devices','users','sessions','device_commands','admin_tokens','auth_events'];
    const snapshot=async()=>Object.fromEntries(await Promise.all(inherited.map(async table=>[table,await rows('SELECT * FROM '+table+' ORDER BY 1')])));
    const before=await snapshot();
    await apply(files.at(-1));
    assert.deepEqual(await snapshot(),before);
    const schema=await rows("PRAGMA table_info('support_chat_messages')");
    assert.deepEqual(schema.map(x=>x.name),['seq','session_id','id','direction','text','created_at']);
    assert.deepEqual((await rows("PRAGMA table_info('support_chat_seen')")).map(x=>x.name),['session_id','through_seq']);
    const add=(sid,id,dir='guest',text='synthetic fixture text')=>run('INSERT INTO support_chat_messages(session_id,id,direction,text,created_at) VALUES(?,?,?,?,?)',sid,id,dir,text,now());
    const counts=async sid=>[
      (await rows('SELECT count(*) AS n FROM support_chat_messages WHERE session_id=?',sid))[0].n,
      (await rows('SELECT count(*) AS n FROM support_chat_seen WHERE session_id=?',sid))[0].n
    ];
    let next=0;
    async function populate(sid='s1'){
      const id='message-'+(++next);
      await add(sid,id);
      await add(sid,id+'-reply','staff');
      await run('INSERT INTO support_chat_seen(session_id,through_seq) SELECT ?,MAX(seq) FROM support_chat_messages WHERE session_id=?',sid,sid);
      assert.deepEqual(await counts(sid),[2,1]);
      return id;
    }
    const first=await populate();
    await populate('s2');
    await assert.rejects(()=>add('s1',first),/UNIQUE/i);
    await assert.rejects(()=>add('s1',first,'staff'),/UNIQUE/i,'cross-direction duplicate cannot poison history');
    await assert.rejects(()=>add('s1','bad','invalid'),/CHECK/i);
    await assert.rejects(()=>add('s1','empty','guest',''),/CHECK/i);
    await assert.rejects(()=>add('s1','long','staff','x'.repeat(501)),/CHECK/i);
    await assert.rejects(()=>add('s1','nul','staff','x\u0000y'),/CHECK/i);
    await assert.rejects(()=>add('unknown','foreign'),/FOREIGN KEY/i);
    await assert.rejects(()=>run("UPDATE support_chat_seen SET through_seq=-1 WHERE session_id='s1'"),/CHECK/i);
    const maxBefore=(await rows('SELECT MAX(seq) AS max FROM support_chat_messages'))[0].max;
    async function purge(statements,{populateAgain=true,sid='s1'}={}){
      await db.batch(statements.map(s=>Array.isArray(s)?db.prepare(s[0]).bind(...s.slice(1)):db.prepare(s)));
      assert.deepEqual(await counts(sid),[0,0],'both message and seen must disappear atomically');
      assert.deepEqual(await counts('s2'),[2,1],'unrelated session must stay intact');
      if(populateAgain)await populate(sid);
    }
    await purge([["UPDATE sessions SET ended_at=? WHERE id='s1'",now()],"UPDATE sessions SET ended_at=NULL WHERE id='s1'"]);
    assert.ok((await rows("SELECT MIN(seq) AS min FROM support_chat_messages WHERE session_id='s1'"))[0].min>maxBefore,'sequence never repeats on re-open');
    await purge(["UPDATE sessions SET pc_id='pc3' WHERE id='s1'","UPDATE sessions SET pc_id='pc1' WHERE id='s1'"]);
    await purge(["UPDATE sessions SET user_id='u3' WHERE id='s1'","UPDATE sessions SET user_id='u1' WHERE id='s1'"]);
    await purge(["UPDATE sessions SET private_admin=1 WHERE id='s1'","UPDATE sessions SET private_admin=0 WHERE id='s1'"]);
    await purge(["UPDATE users SET banned=1 WHERE id='u1'","UPDATE users SET banned=0 WHERE id='u1'"]);
    await purge([["UPDATE users SET deleted_at=? WHERE id='u1'",now()],"UPDATE users SET deleted_at=NULL WHERE id='u1'"]);
    await purge(["UPDATE users SET auth_version=2 WHERE id='u1'","UPDATE users SET auth_version=1 WHERE id='u1'"]);
    await purge(["UPDATE devices SET approved=0 WHERE id='pc1'","UPDATE devices SET approved=1 WHERE id='pc1'"]);
    await purge([["UPDATE devices SET deleted_at=? WHERE id='pc1'",now()],"UPDATE devices SET deleted_at=NULL WHERE id='pc1'"]);
    await purge(["UPDATE devices SET credentials_version=2 WHERE id='pc1'","UPDATE devices SET credentials_version=1 WHERE id='pc1'"]);
    await run("UPDATE users SET display_name='benign change' WHERE id='u1'");
    await run("UPDATE devices SET machine_name='benign change' WHERE id='pc1'");
    await run("UPDATE sessions SET end_reason='benign change' WHERE id='s1'");
    assert.deepEqual(await counts('s1'),[2,1]);
    await purge([["INSERT OR REPLACE INTO sessions(id,pc_id,user_id,started_at) VALUES('s1','pc1','u1',?)",now()]]);
    await purge(["UPDATE sessions SET id='renamed' WHERE id='s1'"],{populateAgain:false});
    assert.deepEqual(await counts('renamed'),[0,0]);
    await populate('renamed');
    await purge(["DELETE FROM sessions WHERE id='renamed'"],{populateAgain:false,sid:'renamed'});
    assert.equal((await rows("SELECT count(*) AS n FROM sessions WHERE id='history'"))[0].n,1);
  } finally {await mf.dispose();}
});
