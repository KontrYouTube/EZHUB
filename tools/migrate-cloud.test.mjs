import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { prepareSnapshot, buildSql } from './migrate-cloud.mjs';

const uuid = n => '12345678-1234-4234-8234-' + n.toString().padStart(12,'0');
const ts = '2026-12-26T12:00:00.000Z';
const at = '2026-12-26T11:00:00.000Z';
const hash = 'pbkdf2$210000$' + Buffer.alloc(16,1).toString('base64') + '$' + Buffer.alloc(32,2).toString('base64');
const secret = Buffer.alloc(32,3).toString('base64');
const snap = () => ({
  format:'clubshell-private-pg-1', exportedAt:ts,
  club:{id:uuid(1),name:'Synthetic Club',enrollment_key_hash:'ab'.repeat(32),settings_version:3,policy_version:2,
    branding:{clubName:'Synthetic Club',tint:'#FF3333',wallpaperUrl:'https://local.invalid/image?secret=fake'},
    policy:{version:2,explorer:{hideTaskbar:true},usb:{allowStorage:false}},updated_at:at},
  users:[
    {id:uuid(2),username:'admin',role:'admin',display_name:'Administrator',password_hash:hash,banned:false,created_at:at,prefs:{}},
    {id:uuid(3),username:'ez1',role:'member',display_name:'Player One',password_hash:hash,banned:false,created_at:at,prefs:{volume:50,locale:'ru'}},
    {id:uuid(4),username:'legacy-user',role:'member',display_name:'Legacy',password_hash:hash,banned:false,created_at:at,prefs:{}}
  ],
  devices:[
    {id:uuid(5),hwid:'a1'.repeat(32),number:1,approved:true,name:'EZ1',machine_name:'EZ-HUB-1',signing_secret:secret,credentials_version:7,agent_version:'1.0.35',shell_version:'1.0.35',hardware:{cpu:'Synthetic'},last_heartbeat_at:at,ip_address:'192.168.10.1',network:{lanIpv4:'192.168.10.1'},mac_address:'11:22:33:44:55:66',maintenance:false},
    {id:uuid(6),hwid:'b2'.repeat(32),number:1,approved:false,name:'old pending',machine_name:'old',signing_secret:secret,credentials_version:1}
  ],
  sessions:[{id:uuid(7),pc_id:uuid(5),user_id:uuid(3),private_session:true,state:'active',started_at:at}],
  calls:[{id:uuid(8),pc_id:uuid(5),user_id:uuid(3),user_name:'ez1',category:'help',message:'legacy detail',source:'direct',at,received_at:at,status:'open'}],
  audits:[{id:uuid(9),action:'privateAccountUpsert',user_id:uuid(3),pc_id:uuid(5),at,detail:'sensitive archive only'}],
  sessionEvents:[{id:'73',session_id:uuid(7),pc_id:uuid(5),type:'start',at,data:{secret:'archive only'}}],
  downloads:[{id:uuid(10),pc_id:uuid(5),pc_name:'EZ1',pc_number:1,user_id:uuid(3),username:'ez1',session_id:uuid(7),
    status:'approved',file_name:'safe.zip',extension:'zip',domain:'example.com',size_bytes:100,
    created_at:at,expires_at:'2026-12-26T11:02:00.000Z'}],
  downloadEvents:[{id:uuid(11),request_id:uuid(10),at,action:'approved',actor_kind:'admin',actor_id:uuid(2)}],
  archiveCounts:{legacyCommercialRows:2}
});

test('open sessions require explicit authorized maintenance conversion',()=>{
  assert.throws(()=>prepareSnapshot(snap()),/open session/i);
  const plan=prepareSnapshot(snap(),{closeOpenSessions:true});
  assert.equal(plan.tables.sessions[0].ended_at,ts);
  assert.equal(plan.tables.sessions[0].end_reason,'admin');
  assert.equal(plan.report.closedOpenSessions,1);
});

test('preserves exact hashes/device identity, archives incompatible rows and kills old approvals',()=>{
  const plan=prepareSnapshot(snap(),{closeOpenSessions:true});
  assert.equal(plan.tables.users.length,2);
  assert.equal(plan.tables.users[0].password_hash,hash);
  assert.equal(plan.tables.devices.length,1);
  assert.equal(plan.tables.devices[0].id,uuid(5));
  assert.equal(plan.tables.devices[0].signing_secret,secret);
  assert.equal(plan.tables.devices[0].credentials_version,7);
  assert.equal(plan.tables.download_requests[0].status,'cancelled');
  assert.equal(plan.tables.download_requests[0].credential_version,0);
  assert.equal(plan.tables.download_requests[0].auth_version,0);
  assert.equal(plan.tables.download_requests[0].connection_epoch,'00000000-0000-0000-0000-000000000000');
  assert.equal(plan.tables.download_request_events.filter(e=>e.action==='cancelled').length,1);
  assert.equal(plan.tables.club_events[0].detail,null);
  assert.equal(plan.tables.admin_calls[0].message,null);
  assert(!plan.tables.club_settings[0].branding_json.includes('secret'));
  assert(!JSON.stringify(plan.report).includes(hash));
  assert(!JSON.stringify(plan.report).includes(secret));
  assert(!JSON.stringify(plan.report).includes('ab'.repeat(32)));
  assert.equal(plan.report.archived.users,1);
  assert.equal(plan.report.archived.devices,1);
});

test('rejects privilege transformation, unsafe hash, duplicate seat and invalid source enrollment',()=>{
  const bad=snap();bad.users[0].role='member';
  assert.throws(()=>prepareSnapshot(bad,{closeOpenSessions:true}),/role/i);
  const weak=snap();weak.users[1].password_hash='plaintext';
  assert.throws(()=>prepareSnapshot(weak,{closeOpenSessions:true}),/hash/i);
  const dup=snap();dup.devices[1].approved=true;
  assert.throws(()=>prepareSnapshot(dup,{closeOpenSessions:true}),/duplicate/i);
  const key=snap();key.club.enrollment_key_hash='plaintext';
  assert.throws(()=>prepareSnapshot(key,{closeOpenSessions:true}),/enrollment/i);
});

test('archive suspicious file metadata instead of migrating a raw source URL',()=>{
  const source=snap();source.downloads[0].domain='example.com/file?token=synthetic-secret';
  const plan=prepareSnapshot(source,{closeOpenSessions:true});
  assert.equal(plan.tables.download_requests.length,0);
  assert.equal(plan.tables.download_request_events.length,0);
  assert.equal(plan.report.archived.downloads,1);
  assert(!buildSql(plan).includes('synthetic-secret'));
  assert(!JSON.stringify(plan.report).includes('synthetic-secret'));
});

test('generated D1 SQL is deterministic and refuses a different source or a live target', {skip: !existsSync(new URL('../server/cloudflare-worker/migrations/0003_club.sql', import.meta.url))},()=>{
  const first=prepareSnapshot(snap(),{closeOpenSessions:true});
  const sql=buildSql(first);
  assert.equal(sql,buildSql(prepareSnapshot(snap(),{closeOpenSessions:true})));
  const setup=()=>{
    const db=new DatabaseSync(':memory:');
    const migrations=new URL('../server/cloudflare-worker/migrations/',import.meta.url);
    for (const file of readdirSync(migrations).filter(x=>x.endsWith('.sql')).sort())
      db.exec(readFileSync(new URL(file,migrations),'utf8'));
    return db;
  };
  const db=setup();
  db.exec(sql);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM devices').get().n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM download_requests WHERE status IN (\'approved\',\'pending\')').get().n,0);
  db.exec(sql);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,2);
  const changed=snap();changed.club.name='Different';
  assert.throws(()=>db.exec(buildSql(prepareSnapshot(changed,{closeOpenSessions:true}))),/constraint/i);
  db.close();
  const live=setup();
  live.exec("INSERT INTO users(id,username,password_hash,role,display_name) VALUES ('existing','ez1',NULL,'member','Existing')");
  assert.throws(()=>live.exec(sql),/constraint/i);
  live.close();
});