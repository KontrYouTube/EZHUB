import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateRawSync,crc32} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {readUpdateArchive} from '../src/updateArchive.ts';

const msi=Buffer.from([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1,1,2,3]);
const manifest=Buffer.from('{"fixture":"Тест"}\n'), signature=Buffer.from('A'.repeat(512));
const items=[['ClubShell.msi',msi],['manifest.json',manifest],['manifest.sig',signature]];
function zip(entries,{method=8,flags=0,edit}={}){
 const locals=[],central=[];let offset=0;
 for(const [name,raw] of entries){
  const n=Buffer.from(name),data=method===8?deflateRawSync(raw):raw;
  const l=Buffer.alloc(30),c=Buffer.alloc(46);
  l.writeUInt32LE(0x04034b50);l.writeUInt16LE(20,4);l.writeUInt16LE(flags,6);l.writeUInt16LE(method,8);
  l.writeUInt32LE(crc32(raw),14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(raw.length,22);l.writeUInt16LE(n.length,26);
  c.writeUInt32LE(0x02014b50);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(flags,8);c.writeUInt16LE(method,10);
  c.writeUInt32LE(crc32(raw),16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(raw.length,24);c.writeUInt16LE(n.length,28);c.writeUInt32LE(offset,42);
  edit?.({name,l,c,data,raw});
  locals.push(l,n,data);central.push(c,n);offset+=l.length+n.length+data.length;
 }
 const dir=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
 return new File([Buffer.concat([...locals,dir,end])],'update.zip');
}
test('extracts precisely the three files, preserving signed bytes for stored and Deflate archives',async()=>{
 for(const method of [0,8]){
  const r=await readUpdateArchive(zip(items,{method}),1024);
  for(const [file,name,raw] of [[r.msi,'ClubShell.msi',msi],[r.manifest,'manifest.json',manifest],[r.signature,'manifest.sig',signature]]){
   assert.equal(file.name,name);assert.deepEqual(Buffer.from(await file.arrayBuffer()),raw);
  }
 }
});
test('rejects duplicate, missing, extra, nested, encrypted, unsupported or unsafe entries before upload',async()=>{
 for(const archive of [zip(items.slice(0,2)),zip([items[0],items[0],items[1]]),zip([...items,['evil.exe',msi]]),zip([['../ClubShell.msi',msi],...items.slice(1)]),zip(items,{flags:1}),zip(items,{method:9}),zip(items,{edit:({name,l,c})=>{if(name==='ClubShell.msi'){l.writeUInt32LE(1025,22);c.writeUInt32LE(1025,24);}}})]){
  await assert.rejects(readUpdateArchive(archive,1024));
 }
});
test('rejects bad CRC, truncated ZIP, forged sizes and bounded decompression bomb',async()=>{
 const wrongCRC=zip(items,{edit:({name,l,c})=>{if(name==='manifest.sig'){l.writeUInt32LE(1,14);c.writeUInt32LE(1,16);}}});
 const forged=zip(items,{edit:({name,l,c})=>{if(name==='ClubShell.msi'){l.writeUInt32LE(8,22);c.writeUInt32LE(8,24);}}});
 const big=zip([['ClubShell.msi',Buffer.alloc(4096)],...items.slice(1)],{edit:({name,l,c})=>{if(name==='ClubShell.msi'){l.writeUInt32LE(8,22);c.writeUInt32LE(8,24);}}});
 for(const a of [wrongCRC,forged,big,new File([zip(items).slice(0,-1)],'bad.zip')]) await assert.rejects(readUpdateArchive(a,1024));
});
test('rejects cancelled extraction before reading',async()=>{const controller=new AbortController();controller.abort();await assert.rejects(readUpdateArchive(zip(items),1024,controller.signal),{name:'AbortError'});});
test('reads the actual signed release without modifying any bytes', {skip:!process.env.EZHUB_ZIP_FIXTURE}, async()=>{
 const raw=await readFile(process.env.EZHUB_ZIP_FIXTURE);const result=await readUpdateArchive(new File([raw],'EZHUB-Update-1.0.55.zip'),128*1024*1024);
 const hash=async f=>createHash('sha256').update(Buffer.from(await f.arrayBuffer())).digest('hex');
 assert.equal(await hash(result.msi),'6759ae5e6349b9ae0aa0b161911f2234ae0a5fad5700a39bb23dad266bd36e84');
 assert.equal(await hash(result.manifest),'5f086044c2bd47daae2a25259c2578282ee57fb223605f4b19a19a487f67a301');
});
