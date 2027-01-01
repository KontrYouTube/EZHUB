import { DatabaseSync } from 'node:sqlite';
import { readdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
const state=resolve(process.argv[2]??'');
if(state.toLowerCase()!=='c:\\ezhub-test\\worker\\.sandbox-state')throw Error('Only the disposable guest state can be restored');
const dir=join(state,'resources','d1','miniflare-D1DatabaseObject');
const candidates=readdirSync(dir).filter(n=>/^[a-f0-9]{64}\.sqlite$/.test(n));
if(candidates.length!==1)throw Error('Unexpected test DB count');
const db=new DatabaseSync(join(dir,candidates[0]));
db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE;');
try{
 if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sandbox_migrations'").get())throw Error('Not a home test database');
 const stamp=new Date().toISOString();
 const old=db.prepare('SELECT id,number FROM devices WHERE deleted_at IS NULL AND approved=1 AND number=1').all();
 if(old.length>1)throw Error('Ambiguous old home seat');
 const prior=old.length?db.prepare('SELECT allow_guest_downloads FROM home_pc_downloads WHERE pc_id=?').get(old[0].id):null;
 for(const d of old){
  db.prepare("UPDATE sessions SET ended_at=?,end_reason='homeSandboxReset' WHERE pc_id=? AND ended_at IS NULL").run(stamp,d.id);
  db.prepare('DELETE FROM user_tokens WHERE pc_id=?').run(d.id);
  db.prepare('DELETE FROM refresh_tokens WHERE pc_id=?').run(d.id);
  db.prepare('UPDATE devices SET approved=0,deleted_at=?,number=(SELECT MAX(number)+1 FROM devices) WHERE id=?').run(stamp,d.id);
 }
 db.prepare('DELETE FROM admin_tokens').run();
 db.exec('COMMIT');
 writeFileSync(join(state,'restore-policy.json'),JSON.stringify({allowGuestDownloads:prior?.allow_guest_downloads===1}));
 console.log('Home fixture restored; old ephemeral EZ1 archived, new device may enroll.');
}catch(e){try{db.exec('ROLLBACK')}catch{}throw e;}finally{db.close()}
