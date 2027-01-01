/*
 * Offline migration planner for a single ClubShell Private PostgreSQL export.
 * No network I/O, database connection or deployment; never logs secret fields.
 * The SQL and worker-secret material are sensitive files and are written only by --write.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, statSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const RESERVED = new Set(['admin','ez1','ez2','ez3','ez4','ez5']);
const NIL = '00000000-0000-0000-0000-000000000000';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]{64}$/i;
const STATUS = new Set(['pending','approved','denied','consumed','cancelled','expired']);
const RESULTS = new Set(['completed','failed','cancelled']);
const ACTIONS = new Set([...STATUS,'downloadCompleted','downloadFailed','downloadCancelled']);
const POLICY_FIELDS = {
  shellReplacement:['enabled','shellExe'],
  processAllowlist:['mode','patterns'],
  usb:['allowStorage','allowHid'],
  webFilter:['enabled','blockedDomains','allowedDomains','dnsServers','blockResolvedIps','protectedDomains'],
  explorer:['disableTaskManager','disableRun','disableSettings','hideTaskbar','disableAltTab','disableWinKey','blockedKeyCombos'],
  power:['idleShutdownMin','scheduledShutdown'],
  updates:['channel','autoInstall'],
  anticheat:['required','blockOnViolation'],
  kiosk:['idleTimeoutSec','adsIntervalSec','allowVirtualKeyboard']
};
const POLICY_SECTIONS = Object.keys(POLICY_FIELDS);
const PREFFIELDS = ['theme','locale','volume','muted','uiSounds','showMetricsOverlay','favorites','mouse'];
const SAFE_ACTIONS = /^(private|pc|policy|call|session|catalog|game|admin|maintenance|reboot|shutdown|lock|unlock|command)/i;
function fail(message) { throw new Error(message); }
function object(v) { return v !== null && typeof v==='object' && !Array.isArray(v); }
function rows(source,name) {
  const r=source[name]??[];
  if(!Array.isArray(r)||r.some(x=>!object(x))) fail('Invalid '+name+' collection');
  return r;
}
function id(v,field) { if(typeof v!=='string'||!UUID.test(v)||v.toLowerCase()===NIL) fail('Invalid '+field+' ID'); return v.toLowerCase(); }
function normid(v) { return typeof v==='string'&&UUID.test(v)?v.toLowerCase():null; }
function date(v,field='timestamp') {
  if(typeof v!=='string'||!Number.isFinite(Date.parse(v))) fail('Invalid '+field);
  return new Date(v).toISOString();
}
function optdate(v,f) { return v==null?null:date(v,f); }
function text(v,f,max=400,empty=false) {
  if(typeof v!=='string'||v.length>max||(!empty&&v.length===0)||v.includes('\0')) fail('Invalid '+f);
  return v;
}
function opttext(v,f,max=400) { return v==null?null:text(v,f,max,true); }
function integer(v,f,min=0,max=Number.MAX_SAFE_INTEGER) {
  if(!Number.isSafeInteger(v)||v<min||v>max) fail('Invalid '+f); return v;
}
function optint(v,f,min=0,max=Number.MAX_SAFE_INTEGER) { return v==null?null:integer(v,f,min,max); }
function bool(v) { return v===true||v===1?1:0; }
function sha(v){return createHash('sha256').update(v).digest('hex');}
function stable(v) {
  if(Array.isArray(v)) return '['+v.map(stable).join(',')+']';
  if(object(v)) return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}';
  return JSON.stringify(v);
}
function b64(v,len) {
  if(typeof v!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(v)) return false;
  const b=Buffer.from(v,'base64');
  return b.byteLength===len&&b.toString('base64')===v;
}
function password(v) {
  if(typeof v!=='string') fail('Reserved active account has no compatible password hash');
  const [tag,count,salt,digest,...extra]=v.split('$');
  if(tag!=='pbkdf2'||!/^\d+$/.test(count??'')||extra.length||
      Number(count)<210000||Number(count)>10000000||!b64(salt,16)||!b64(digest,32))
    fail('Reserved account password hash unsupported; reset through authorized original admin before migration');
  return v;
}
function pick(v,keys) {
  if(!object(v)) return {};
  return Object.fromEntries(keys.filter(k=>Object.hasOwn(v,k)).map(k=>[k,v[k]]));
}
function json(v){return JSON.stringify(v);}
function oid(source,tag) {
  const s=sha(tag+':'+source).slice(0,32);
  return s.slice(0,8)+'-'+s.slice(8,12)+'-5'+s.slice(13,16)+'-8'+s.slice(17,20)+'-'+s.slice(20,32);
}
function archiveCounter(report,table){report.archived[table]=(report.archived[table]??0)+1;}
function unique(set,key,field){if(set.has(key)) fail('Duplicate '+field);set.add(key);}
function sanitizeBranding(src,report) {
  // No external URL, uploaded media reference, or unrecognized config field is ever transferred.
  const p=pick(src,['clubName','tagline','theme','font','tint','lock','idle','desktop']);
  for(const screen of ['lock','idle','desktop']){
    if(object(p[screen])) p[screen]=pick(p[screen],['logo','dim','layout','title','subtitle','showClock','showGreeting','showPcName']);
    if(object(p[screen]?.logo)) p[screen].logo=pick(p[screen].logo,['show','name','position','size']);
  }
  if(stable(p)!==stable(src??{})) report.brandingFieldsArchived=true;
  return p;
}
function safePolicy(src,version,at) {
  if(src!=null&&!object(src))fail('Invalid policy snapshot');
  if(object(src)&&Object.keys(src).some(k=>!['version','updatedAt',...POLICY_SECTIONS].includes(k)))
    fail('Unrecognized source policy section; review it before cloud cutover rather than weakening the policy');
  const p=pick(src,POLICY_SECTIONS);
  for(const section of POLICY_SECTIONS){
    if(p[section]!=null&&!object(p[section])) fail('Invalid policy section');
    if(object(p[section])&&Object.keys(p[section]).some(k=>!POLICY_FIELDS[section].includes(k)))
      fail('Unsupported source policy setting; review compatibility before cloud cutover');
  }
  // Source policy is intended for the same owner-managed kiosks. Preserve the sections without silently loosening them.
  // The explicit private mode requirements override only time limits and cutover auto-update.
  p.version=version;p.updatedAt=at;
  p.kiosk={...(p.kiosk??{}),idleTimeoutSec:0,adsIntervalSec:0};
  p.power={...(p.power??{}),idleShutdownMin:null,scheduledShutdown:null};
  p.updates={...(p.updates??{}),autoInstall:false};
  return p;
}
function ensureReserved(u) {
  const username=text(u.username,'username',32).toLowerCase();
  if(!RESERVED.has(username)) return null;
  if((username==='admin'&&u.role!=='admin')||(username!=='admin'&&u.role!=='member'))
    fail('Reserved account role does not match the private club role; no role elevation during migration');
  return username;
}
function ipText(v,f) { return opttext(v,f,64); }
function safeDetail(s) {
  if(typeof s!=='string'||!/^[A-Za-z][A-Za-z0-9_.:-]{0,95}$/.test(s)) return null;
  return s;
}

export function prepareSnapshot(source,{closeOpenSessions=false}={}) {
  if(!object(source)||source.format!=='clubshell-private-pg-1'||!object(source.club)) fail('Wrong offline source snapshot format');
  const club=source.club, clubId=id(club.id,'club');
  const exportedAt=date(source.exportedAt,'export time');
  if(typeof club.enrollment_key_hash!=='string'||!HEX.test(club.enrollment_key_hash))
    fail('Missing or invalid enrollment key hash; authorize original key transfer or rotation');
  const report={format:source.format,clubId,exportedAt,archived:{},imported:{},closedOpenSessions:0,cancelledOpenDownloads:0,
    brandingFieldsArchived:false,missingAccounts:[]};
  // These values are sensitive and deliberately excluded from the public report.
  const secrets={CLUB_ID:clubId,CLUB_KEY_HASH:club.enrollment_key_hash.toLowerCase()};
  const tables=Object.fromEntries(['users','devices','sessions','club_settings','player_prefs','admin_calls','session_events','club_events',
    'download_requests','download_request_events'].map(t=>[t,[]]));
  const names=new Set(),userIds=new Set(),deviceIds=new Set(),seenNumbers=new Set(),seenHwids=new Set(),sessionIds=new Set();
  for(const u of rows(source,'users')){
    const username=ensureReserved(u);
    if(username===null){archiveCounter(report,'users');continue;}
    const uid=id(u.id,'user');unique(names,username,'reserved username');unique(userIds,uid,'user ID');
    const deleted_at=optdate(u.deleted_at);
    const banned=bool(u.banned)||bool(u.blacklisted);
    if(username==='admin'&&(deleted_at||banned)) fail('Reserved admin is banned or deleted; resolve safely before migration');
    const password_hash=u.password_hash==null&&(banned||deleted_at)?null:password(u.password_hash);
    const created_at=date(u.created_at,'account creation');
    tables.users.push({id:uid,username,password_hash,role:u.role,display_name:text(u.display_name??username,'display name',200),
      banned,deleted_at,auth_version:1,created_at});
    if(object(u.prefs)&&Object.keys(u.prefs).length)
      tables.player_prefs.push({user_id:uid,prefs_json:json(pick(u.prefs,PREFFIELDS)),updated_at:exportedAt});
  }
  for(const n of RESERVED) if(!names.has(n)) report.missingAccounts.push(n);
  for(const d of rows(source,'devices')){
    // Pending, soft-deleted, or unbound placeholders cannot own a cloud seat; their full identities stay in the archive.
    if(d.deleted_at||!bool(d.approved)||!d.hwid){archiveCounter(report,'devices');continue;}
    const did=id(d.id,'device');const hwid=text(d.hwid,'device HWID',64).toLowerCase();
    if(!HEX.test(hwid))fail('Invalid paired device HWID');
    const number=integer(d.number,'device number',1,9999);
    if(!b64(d.signing_secret,32)) fail('Paired device signing secret missing/unsupported; re-enroll through authorized migration, never auto-approve');
    unique(deviceIds,did,'device ID');unique(seenNumbers,number,'device number');unique(seenHwids,hwid,'device HWID');
    tables.devices.push({id:did,hwid,machine_name:text(d.name||d.machine_name||('EZ'+number),'device name',200),
      number,approved:1,deleted_at:null,signing_secret:d.signing_secret,credentials_version:integer(d.credentials_version,'credential version',1),
      ip_address:ipText(d.ip_address,'device IP')??'',mac_address:opttext(d.mac_address,'device MAC',64)??'',
      agent_version:opttext(d.agent_version,'agent version',64)||'0.0.0',hardware:json(object(d.hardware)?d.hardware:{}),
      // Previous last-seen/connectivity does not establish a live cloud connection.
      last_seen_at:null,network:object(d.network)?json(d.network):null,shell_version:opttext(d.shell_version,'shell version',64)||'0.0.0',
      maintenance:bool(d.maintenance)});
  }
  for(const s of rows(source,'sessions')){
    if(!bool(s.private_session)||!deviceIds.has(normid(s.pc_id))||!userIds.has(normid(s.user_id))){
      archiveCounter(report,'sessions');continue;
    }
    const sid=id(s.id,'session');unique(sessionIds,sid,'session ID');
    const uid=normid(s.user_id),started_at=date(s.started_at,'session start');
    let ended_at=optdate(s.ended_at),end_reason=opttext(s.end_reason,'session end reason',64);
    if(s.state!=='ended'||!ended_at){
      if(!closeOpenSessions) fail('Open session in source: finish activity or explicitly authorize closing copied history at cutover');
      if(started_at>exportedAt)fail('Open session starts after snapshot');
      ended_at=exportedAt;end_reason='admin';report.closedOpenSessions++;
    }
    if(ended_at<started_at)fail('Invalid session chronology');
    const user=tables.users.find(u=>u.id===uid);
    tables.sessions.push({id:sid,pc_id:normid(s.pc_id),user_id:uid,started_at,ended_at,end_reason:end_reason??'admin',
      private_admin:user.role==='admin'?1:0});
  }
  const version=integer(club.settings_version??1,'settings version',1);
  const policyVersion=Math.max(1,integer(club.policy_version??0,'policy version',0));
  const updated_at=optdate(club.updated_at)??exportedAt;
  const branding=sanitizeBranding(club.branding??{},report);
  if(!branding.clubName) branding.clubName=text(club.name??'EZHUB','club name',200);
  tables.club_settings.push({id:1,version,branding_json:json(branding),
    policy_json:json(safePolicy(club.policy,policyVersion,updated_at)),policy_version:policyVersion,
    policy_custom:bool(club.policy_custom),catalog_version:'1',updated_at});
  for(const call of rows(source,'calls')){
    if(!deviceIds.has(normid(call.pc_id))){archiveCounter(report,'calls');continue;}
    const userId=userIds.has(normid(call.user_id))?normid(call.user_id):null;
    const user=tables.users.find(u=>u.id===userId);
    const status=text(call.status,'call status',16);
    if(!['open','acked','resolved'].includes(status))fail('Invalid call status');
    if(call.message)archiveCounter(report,'callMessages');
    tables.admin_calls.push({id:id(call.id,'call'),pc_id:normid(call.pc_id),user_id:userId,
      username:user?.username??null,category:text(call.category,'call category',32),message:null,
      source:text(call.source,'call source',32),at:date(call.at),received_at:date(call.received_at),
      status,acked_at:optdate(call.acked_at),acked_by:null,resolved_at:optdate(call.resolved_at),idempotency_key:null});
  }
  for(const e of rows(source,'sessionEvents')){
    if(!sessionIds.has(normid(e.session_id))||!deviceIds.has(normid(e.pc_id))){archiveCounter(report,'sessionEvents');continue;}
    const type=safeDetail(e.type);
    if(!type){archiveCounter(report,'sessionEvents');continue;}
    tables.session_events.push({session_id:normid(e.session_id),event_id:oid(String(e.id),'pg-session-event'),
      pc_id:normid(e.pc_id),type,at:date(e.at),data_json:null});
    if(e.data)archiveCounter(report,'sessionEventDetails');
  }
  for(const a of rows(source,'audits')){
    const kind=safeDetail(a.action);
    if(!kind||!SAFE_ACTIONS.test(kind)){archiveCounter(report,'audits');continue;}
    tables.club_events.push({id:id(a.id,'audit'),kind,user_id:userIds.has(normid(a.user_id))?normid(a.user_id):null,
      pc_id:deviceIds.has(normid(a.pc_id))?normid(a.pc_id):null,at:date(a.at),detail:null});
    if(a.detail||a.meta)archiveCounter(report,'auditDetails');
  }
  // Imported history never has a transferable capability: all nonterminal requests become cancelled,
  // and all token hashes, fingerprints, login generations and credentials are replaced with non-authorizing values.
  const downloadIds=new Set();
  for(const d of rows(source,'downloads')){
    const did=id(d.id,'download');
    // Do not upload unexpected legacy path/URL-shaped metadata; complete original row remains in the PG archive.
    if(typeof d.file_name!=='string'||d.file_name.length===0||d.file_name.length>255||
       /[\\/:*?"<>|\x00-\x1f\x7f]/u.test(d.file_name)||d.file_name==='.'||d.file_name==='..'||
       typeof d.domain!=='string'||! /^[a-z0-9.-]{1,253}$/i.test(d.domain)){
      archiveCounter(report,'downloads');continue;
    }
    unique(downloadIds,did,'download ID');
    if(!STATUS.has(d.status)) fail('Invalid download authorization state');
    const originalStatus=d.status,active=['pending','approved'].includes(originalStatus);
    const status=active?'cancelled':originalStatus;
    const created_at=date(d.created_at),expires_at=date(d.expires_at);
    if(expires_at<created_at)fail('Invalid download chronology');
    const consumed_at=status==='consumed'?date(d.consumed_at,'consumed time'):null;
    const result_status=d.result_status??null;
    if(result_status!==null&&(!RESULTS.has(result_status)||status!=='consumed'))fail('Invalid download result');
    const result_at=result_status?date(d.result_at,'result time'):null;
    if(result_at&&result_at<consumed_at)fail('Invalid result chronology');
    tables.download_requests.push({id:did,pc_id:id(d.pc_id,'download device'),pc_name:text(d.pc_name,'PC name',200),
      pc_number:integer(d.pc_number,'PC number',1,9999),user_id:id(d.user_id,'download user'),
      username:RESERVED.has(d.username)?d.username:'legacy',session_id:id(d.session_id,'download session'),
      login_token_hash:sha('archive-no-login:'+did),connection_epoch:NIL,credential_version:0,auth_version:0,
      fingerprint:sha('archive-no-fingerprint:'+did),file_name:text(d.file_name,'download file name',255),
      extension:text(d.extension??'','file extension',32,true),size_bytes:optint(d.size_bytes,'file bytes'),
      domain:text(d.domain,'download domain',253),lan_ipv4:ipText(d.lan_ipv4,'LAN IPv4'),tailscale_ipv4:ipText(d.tailscale_ipv4,'Tailscale IPv4'),
      status,created_at,expires_at,decided_at:optdate(d.decided_at)??(active?exportedAt:null),consumed_at,
      decision_by:d.decision_by==='admin'?'admin':null,result_status,result_at,
      result_bytes:result_status?optint(d.result_bytes,'result bytes'):null});
    if(active){
      report.cancelledOpenDownloads++;
      tables.download_request_events.push({id:oid(did,'cutover-cancel'),request_id:did,at:exportedAt,
        action:'cancelled',actor_kind:'system',actor_id:null});
    }
  }
  for(const e of rows(source,'downloadEvents')){
    const request_id=normid(e.request_id);
    if(!downloadIds.has(request_id)){archiveCounter(report,'downloadEvents');continue;}
    if(!ACTIONS.has(e.action)||!['admin','player','system'].includes(e.actor_kind))fail('Invalid download audit event');
    tables.download_request_events.push({id:id(e.id,'download event'),request_id,at:date(e.at),action:e.action,
      actor_kind:e.actor_kind,actor_id:normid(e.actor_id)});
  }
  for(const t of ['games','launchReports','media']) report.archived[t]=rows(source,t).length;
  // Only numeric archive counts, never fields or secrets from source.
  if(object(source.archiveCounts)) for(const [k,v] of Object.entries(source.archiveCounts))
    if(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(k)&&Number.isSafeInteger(v)&&v>=0) report.archived[k]=v;
  for(const [name,entries] of Object.entries(tables)){
    entries.sort((a,b)=>String(a.id??a.user_id??a.event_id).localeCompare(String(b.id??b.user_id??b.event_id)));
    report.imported[name]=entries.length;
  }
  // Deterministic hash binds SQL and policy decisions; it reveals no raw credential.
  const sourceHash=sha(stable({source,closeOpenSessions}));
  report.snapshotSha256=sourceHash;
  return {tables,secrets,report,sourceHash};
}

function literal(v){
  if(v===null)return 'NULL';
  if(typeof v==='number'&&Number.isSafeInteger(v))return String(v);
  if(typeof v==='string'&&!v.includes('\0'))return "'"+v.replaceAll("'","''")+"'";
  fail('Unsupported SQL literal');
}
const IMPORT_ORDER=['users','devices','sessions','player_prefs','admin_calls','session_events','club_events','download_requests','download_request_events'];
export function buildSql(plan){
  const h=literal(plan.sourceHash);
  const state='ezhub_offline_migration';
    const empty=[...IMPORT_ORDER,'auth_events','auth_attempts','auth_replays','user_tokens','admin_tokens','refresh_tokens','device_state','device_commands','game_catalog','game_launch_reports'].map(t=>'NOT EXISTS(SELECT 1 FROM '+t+')').join(' AND ')+
    " AND EXISTS(SELECT 1 FROM club_settings WHERE id=1 AND version=1 AND policy_version=1 AND policy_custom=0 AND catalog_version='1')";
  const open='(SELECT finished FROM '+state+' WHERE id=1)=0';
  const lines=[
    '-- Sensitive offline migration SQL. Do not publish, paste, or send to unauthorised recipients.',
    '-- Reapplying a completed identical plan does nothing; a different plan or nonempty untracked target fails.',
    'CREATE TABLE IF NOT EXISTS '+state+'(id INTEGER PRIMARY KEY CHECK(id=1),snapshot_sha256 TEXT NOT NULL CHECK(length(snapshot_sha256)=64),finished INTEGER NOT NULL CHECK(finished IN (0,1)));',
    'INSERT INTO '+state+'(id,snapshot_sha256,finished) VALUES (1,CASE WHEN EXISTS(SELECT 1 FROM '+state+' WHERE id=1 AND snapshot_sha256='+h+') OR ('+empty+') THEN '+h+' ELSE NULL END,0) ON CONFLICT(id) DO UPDATE SET snapshot_sha256=CASE WHEN '+state+'.snapshot_sha256=excluded.snapshot_sha256 THEN '+state+'.snapshot_sha256 ELSE NULL END;'
  ];
  const settings=plan.tables.club_settings[0];
  // The schema's seeded standard policy supplies sections absent in old source; one-time override no idle, ads, or unattended upgrade.
  const mergedPolicy='json_set(json_patch(policy_json,'+literal(settings.policy_json)+'),'+
    "'$.version',"+literal(settings.policy_version)+",'$.updatedAt',"+literal(settings.updated_at)+
    ",'$.power.idleShutdownMin',json('null'),'$.power.scheduledShutdown',json('null'),'$.updates.autoInstall',json('false'),'$.kiosk.idleTimeoutSec',0,'$.kiosk.adsIntervalSec',0)";
  lines.push('UPDATE club_settings SET version='+literal(settings.version)+',branding_json=json_patch(branding_json,'+literal(settings.branding_json)+
    '),policy_json='+mergedPolicy+',policy_version='+literal(settings.policy_version)+',policy_custom='+literal(settings.policy_custom)+
    ',catalog_version='+literal(settings.catalog_version)+',updated_at='+literal(settings.updated_at)+' WHERE id=1 AND '+open+';');
  for(const t of IMPORT_ORDER) for(const r of plan.tables[t]){
    const fields=Object.keys(r).join(',');
    const values=Object.values(r).map(literal).join(',');
    const same=Object.entries(r).map(([k,v])=>k+' IS '+literal(v)).join(' AND ');
    // Exact existing rows permit a partial identical resume; any different key/unique collision aborts instead of losing data.
    lines.push('INSERT INTO '+t+'('+fields+') SELECT '+values+' WHERE '+open+' AND NOT EXISTS(SELECT 1 FROM '+t+' WHERE '+same+');');
  }
  const counts=IMPORT_ORDER.map(t=>'(SELECT count(*) FROM '+t+')='+plan.tables[t].length).join(' AND ');
  lines.push('UPDATE '+state+' SET finished=CASE WHEN '+counts+' THEN 1 ELSE 2 END WHERE id=1 AND finished=0 AND snapshot_sha256='+h+';');
  return lines.join('\n')+'\n';
}

function run(argv){
  const args=argv.slice(2);
  const unknown=args.filter(a=>a.startsWith('--')&&!['--close-open-sessions','--write'].includes(a));
  if(unknown.length)fail('Usage: node tools/migrate-cloud.mjs SNAPSHOT.json [--close-open-sessions] [--write OUTPUT_DIRECTORY]');
  const sourcePath=args[0];
  if(!sourcePath||sourcePath.startsWith('--'))fail('Supply an authorized protected offline snapshot file');
  const writeAt=args.indexOf('--write');
  const positional=args.filter((a,i)=>!a.startsWith('--')&&(writeAt===-1||i!==writeAt+1));
  if(positional.length!==1||writeAt!==-1&&(!args[writeAt+1]||args[writeAt+1].startsWith('--')))
    fail('Supply exactly one snapshot and, optionally, one protected output directory');
  if(statSync(sourcePath).size>64*1024*1024)fail('Snapshot too large for the offline planner; archive or split through reviewed import');
  let input;
  try{input=JSON.parse(readFileSync(sourcePath,'utf8').replace(/^\uFEFF/,''));}catch{fail('Invalid offline snapshot JSON');}
  const plan=prepareSnapshot(input,{closeOpenSessions:args.includes('--close-open-sessions')});
  if(writeAt!==-1){
    const target=resolve(args[writeAt+1]);
    mkdirSync(target,{recursive:true,mode:0o700});
    // Never overwrite an older package, and never print source contents or credentials.
    writeFileSync(resolve(target,'import-sensitive.sql'),buildSql(plan),{mode:0o600,flag:'wx'});
    writeFileSync(resolve(target,'worker-secrets-sensitive.json'),JSON.stringify(plan.secrets,null,2)+'\n',{mode:0o600,flag:'wx'});
    writeFileSync(resolve(target,'migration-report.json'),JSON.stringify(plan.report,null,2)+'\n',{mode:0o600,flag:'wx'});
  }
  process.stdout.write(JSON.stringify({...plan.report,mode:writeAt===-1?'dry-run':'prepared-offline'},null,2)+'\n');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{run(process.argv);}catch(e){process.stderr.write('Migration refused: '+ (e instanceof Error?e.message:'unknown error')+'\n');process.exitCode=1;}
}