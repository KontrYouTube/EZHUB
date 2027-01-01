import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

for(const migration of ['migrations/0018_app_catalog_presets.sql','migrations-production/0020_app_catalog_presets.sql']){
 test('catalog expansion invalidates existing ETag without enabling or revoking existing applications: '+migration,()=>{
  const db=new DatabaseSync(':memory:');
  try{
   db.exec("CREATE TABLE club_settings(id INTEGER PRIMARY KEY,catalog_version TEXT,policy_json TEXT); CREATE TABLE private_app_catalog(id TEXT PRIMARY KEY,enabled INTEGER); INSERT INTO club_settings VALUES(1,'old-etag','unchanged-policy'); INSERT INTO private_app_catalog VALUES('explicit-denial',0),('explicit-approval',1)");
   db.exec(readFileSync(migration,'utf8'));
   const row=db.prepare('SELECT * FROM club_settings WHERE id=1').get();
   assert.match(row.catalog_version,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
   assert.equal(row.policy_json,'unchanged-policy');
   assert.deepEqual(db.prepare('SELECT enabled FROM private_app_catalog ORDER BY id').all().map(x=>x.enabled),[1,0]);
  }finally{db.close();}
 });
}
