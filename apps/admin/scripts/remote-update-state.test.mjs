import test from 'node:test';
import assert from 'node:assert/strict';
import {UPDATE_CHUNK_BYTES,UPDATE_MAX_BYTES,MANIFEST_MAX_BYTES,readPublisherManifest,manifestBase64,validSignature,sha256Hex,matchesMsiHeader,releaseMatches,bootstrapRequired,canStageRemote,canApplyRemote,canCancelRemote,activeRemoteTarget} from '../src/remoteUpdateState.ts';

const now=Date.parse('2026-12-26T18:00:00Z'),hex='a'.repeat(64),signature='A'.repeat(512);
const valid={schema:1,version:'1.0.43',component:'agent',channel:'stable',size:UPDATE_CHUNK_BYTES+8,sha256:hex,packageSignature:signature,publishedAt:'2026-12-26T17:00:00Z',expiresAt:'2026-12-27T17:00:00Z',publisherKeyId:'b'.repeat(64),chunkSize:UPDATE_CHUNK_BYTES,chunkSha256:[hex,'c'.repeat(64)],releaseNotes:'Подписанный релиз'};
const bytes=v=>new TextEncoder().encode(JSON.stringify(v)).buffer;
test('accepts only the publisher manifest schema and exact bounded chunks',()=>{
 assert.deepEqual(readPublisherManifest(bytes(valid),UPDATE_MAX_BYTES,now),valid);
 for(const m of [
   {...valid,url:'https://example.invalid/untrusted.msi'},{...valid,privateKey:'test-only'},
   {...valid,component:'shell'},{...valid,channel:'dev'},{...valid,version:'1.0.42-unsigned'},
   {...valid,size:UPDATE_MAX_BYTES+1},{...valid,chunkSize:1},{...valid,chunkSha256:[hex]},
   {...valid,sha256:'wrong'},{...valid,packageSignature:'-----BEGIN PRIVATE KEY-----'},
   {...valid,publisherKeyId:'wrong'},{...valid,expiresAt:'2026-12-26T17:00:00Z'},{...valid,releaseNotes:'a'.repeat(2001)}
 ])assert.throws(()=>readPublisherManifest(bytes(m),UPDATE_MAX_BYTES,now));
 assert.throws(()=>readPublisherManifest(new ArrayBuffer(MANIFEST_MAX_BYTES+1),UPDATE_MAX_BYTES,now));
 assert.equal(validSignature(signature),true);assert.equal(validSignature('-----PRIVATE KEY-----'),false);
 assert.equal(validSignature('A'.repeat(65)),false);
});
test('manifest base64 preserves original bytes; whole MSI SHA and OLE header verification',async()=>{
 const raw=new TextEncoder().encode('{"note":"Тест"}\n');
 assert.deepEqual(Buffer.from(manifestBase64(raw.buffer),'base64'),Buffer.from(raw));
 const blob=new Blob([new Uint8Array([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1,0x01])]);
 assert(matchesMsiHeader(new Uint8Array(await blob.arrayBuffer())));
 assert.equal(matchesMsiHeader(new Uint8Array([1,2,3,4,5,6,7,8])),false);
 const expected=(await import('node:crypto')).createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex');
 assert.equal(await sha256Hex(blob),expected);
});
test('resume only exact raw manifest digest and draft package hash',()=>{
 const r={status:'draft',id:'d'.repeat(64),version:valid.version,sha256:valid.sha256,size:valid.size};
 assert.equal(releaseMatches(r,valid,r.id),true);
 assert.equal(releaseMatches(r,valid,'e'.repeat(64)),false);
 assert.equal(releaseMatches({...r,status:'ready'},valid,r.id),false);
 assert.equal(releaseMatches({...r,sha256:'e'.repeat(64)},valid,r.id),false);
});
test('old and unknown clients require bootstrap; target is strict version upgrade; cancel before apply only',()=>{
 assert.equal(bootstrapRequired('1.0.41'),true);assert.equal(bootstrapRequired('1.0.41.0'),true);
 assert.equal(bootstrapRequired(undefined),true);assert.equal(bootstrapRequired('1.0.42'),false);
 assert.equal(canStageRemote('1.0.42','1.0.42','1.0.43'),true);
 assert.equal(canStageRemote('1.0.41','1.0.41','1.0.43'),false);
 assert.equal(canStageRemote('1.0.43','1.0.43','1.0.43'),false);
 assert.equal(canStageRemote('1.0.42','1.0.44','1.0.43'),false);
 assert.equal(canStageRemote('1.0.42',undefined,'1.0.43'),false);
 assert.equal(canStageRemote('1.0.42','1.0.41','1.0.43'),false);
 assert.equal(canStageRemote('1.0.42','1.0.43','1.0.43'),false);
 for(const s of ['queued','downloading','staged','waiting'])assert.equal(canCancelRemote(s),true);
 for(const s of ['applying','verified','failed','canceled'])assert.equal(canCancelRemote(s),false);
 assert.equal(activeRemoteTarget('applying'),true);assert.equal(activeRemoteTarget('verified'),false);
});


test('installation requires explicit true server capability; stage/cancel unaffected',()=>{
 for(const v of [false,undefined,null,0,'true'])assert.equal(canApplyRemote(v,'staged',false),false);
 assert.equal(canApplyRemote(true,'staged',false),true);
 assert.equal(canApplyRemote(true,'waiting',false),true);
 assert.equal(canApplyRemote(true,'staged',true),false);
 for(const s of ['queued','downloading','applying','verified','failed','canceled'])assert.equal(canApplyRemote(true,s,false),false);
 assert.equal(canStageRemote('1.0.42','1.0.42','1.0.43'),true);
 assert.equal(canCancelRemote('staged'),true);
});