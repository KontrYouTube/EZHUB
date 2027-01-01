/** Narrow, in-browser reader for the existing three-file publisher ZIP.
 * It never extracts to disk, executes files, or bypasses remote signature verification.
 * Classic single-volume ZIP only; bound every compressed and decompressed range.
 */
const MiB=1024*1024;
const FORMAT='Нужен ZIP с файлом ClubShell.msi, manifest.json и manifest.sig в корне архива.';
const BAD='Архив повреждён или содержит неподдерживаемые данные.';
const TOO_BIG='Распакованный файл превышает допустимый размер.';
type Name='ClubShell.msi'|'manifest.json'|'manifest.sig';
type Entry={name:Name;flags:number;method:number;crc:number;compressed:number;size:number;offset:number;start?:number;end?:number};
type ArchiveFiles={manifest:File;signature:File;msi:File};
const names:Name[]=['ClubShell.msi','manifest.json','manifest.sig'];
const decoder=new TextDecoder('utf-8',{fatal:true});
const crcTable=new Uint32Array(256);
for(let n=0;n<256;n++){let c=n;for(let i=0;i<8;i++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;crcTable[n]=c>>>0;}
function abort(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Распаковка отменена','AbortError');}
function crc32(c:number,bytes:Uint8Array){for(const b of bytes)c=(c>>>8)^crcTable[(c^b)&255]!;return c>>>0;}
function validFlags(flags:number,method:number){return (flags&~0x080e)===0&&(method===0||method===8)&&(method===8||(flags&6)===0);}
async function bytesAt(blob:Blob,start:number,len:number,signal?:AbortSignal){
 abort(signal);
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(len)||start<0||len<0||start+len>blob.size)throw Error(BAD);
 const data=await blob.slice(start,start+len).arrayBuffer();abort(signal);
 if(data.byteLength!==len)throw Error(BAD);
 return new DataView(data);
}
function text(v:DataView,start:number,len:number){try{return decoder.decode(new Uint8Array(v.buffer,v.byteOffset+start,len));}catch{throw Error(BAD);}}
function u16(v:DataView,p:number){if(p<0||p+2>v.byteLength)throw Error(BAD);return v.getUint16(p,true);}
function u32(v:DataView,p:number){if(p<0||p+4>v.byteLength)throw Error(BAD);return v.getUint32(p,true);}
async function readEntry(blob:Blob,e:Entry,signal?:AbortSignal):Promise<File>{
 const part=blob.slice(e.start!,e.start!+e.compressed);
 let stream=part.stream();
 if(e.method===8){
  if(typeof DecompressionStream==='undefined')throw Error('Этот браузер не поддерживает распаковку ZIP. Обновите браузер или выберите три файла вручную.');
  try{stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));}catch{throw Error('Браузер не поддерживает распаковку ZIP. Выберите три файла вручную.');}
 }
 const reader=stream.getReader();const chunks:BlobPart[]=[];let total=0,checksum=0xffffffff;
 const cancel=()=>{void reader.cancel().catch(()=>{});};signal?.addEventListener('abort',cancel,{once:true});
 try{
  while(true){
   abort(signal);
   const r=await reader.read();abort(signal);if(r.done)break;
   total+=r.value.byteLength;if(total>e.size)throw Error(TOO_BIG);
   checksum=crc32(checksum,r.value);
   chunks.push(r.value);
  }
  if(total!==e.size||((checksum^0xffffffff)>>>0)!==e.crc)throw Error(BAD);
 }catch(err){if(signal?.aborted)abort(signal);if(err instanceof Error&&err.message===TOO_BIG)throw err;throw Error(BAD);}
 finally{signal?.removeEventListener('abort',cancel);try{await reader.cancel();}catch{}reader.releaseLock();}
 return new File(chunks,e.name,{type:e.name==='manifest.json'?'application/json':e.name==='manifest.sig'?'text/plain':'application/x-msi'});
}
export async function readUpdateArchive(zip:Blob,maxReleaseBytes:number,signal?:AbortSignal):Promise<ArchiveFiles>{
 abort(signal);
 const max=Math.min(maxReleaseBytes,128*MiB);if(!Number.isSafeInteger(max)||max<8)throw Error(TOO_BIG);
 if(zip.size<22||zip.size>max+MiB)throw Error(TOO_BIG);
 const tailStart=Math.max(0,zip.size-65557),tail=await bytesAt(zip,tailStart,zip.size-tailStart,signal);
 let end=-1;
 for(let p=tail.byteLength-22;p>=0;p--){if(u32(tail,p)===0x06054b50&&p+22+u16(tail,p+20)===tail.byteLength){end=p;break;}}
 if(end<0||u16(tail,end+4)!==0||u16(tail,end+6)!==0||u16(tail,end+8)!==3||u16(tail,end+10)!==3)throw Error(FORMAT);
 const cdSize=u32(tail,end+12),cdOffset=u32(tail,end+16);
 if(cdSize<138||cdSize>MiB||cdOffset===0||cdOffset+cdSize!==tailStart+end)throw Error(BAD);
 const cd=await bytesAt(zip,cdOffset,cdSize,signal),entries:Entry[]=[];let i=0;
 for(let index=0;index<3;index++){
  if(i+46>cdSize||u32(cd,i)!==0x02014b50)throw Error(BAD);
  const flags=u16(cd,i+8),method=u16(cd,i+10),crc=u32(cd,i+16),compressed=u32(cd,i+20),size=u32(cd,i+24);
  const nl=u16(cd,i+28),xl=u16(cd,i+30),cl=u16(cd,i+32),offset=u32(cd,i+42),next=i+46+nl+xl+cl;
  if(nl<1||nl>64||next>cdSize||u16(cd,i+34)!==0||!validFlags(flags,method))throw Error(BAD);
  const name=text(cd,i+46,nl) as Name;
  if(!names.includes(name)||entries.some(e=>e.name===name))throw Error(FORMAT);
  const limit=name==='ClubShell.msi'?max:name==='manifest.json'?16*1024:8*1024;
  if(size<(name==='ClubShell.msi'?8:1)||size>limit||compressed===0||compressed>max+MiB||offset>=cdOffset||(method===0&&compressed!==size))throw Error(TOO_BIG);
  entries.push({name,flags,method,crc,compressed,size,offset});i=next;
 }
 if(i!==cdSize)throw Error(BAD);
 for(const e of entries){
  const h=await bytesAt(zip,e.offset,30,signal);
  if(u32(h,0)!==0x04034b50||u16(h,6)!==e.flags||u16(h,8)!==e.method)throw Error(BAD);
  const nl=u16(h,26),xl=u16(h,28);if(nl<1||nl>64)throw Error(BAD);
  const localName=await bytesAt(zip,e.offset+30,nl,signal);if(text(localName,0,nl)!==e.name)throw Error(FORMAT);
  e.start=e.offset+30+nl+xl;e.end=e.start+e.compressed;
  if(e.end>cdOffset)throw Error(BAD);
  if(e.flags&8){
   // Optional data descriptor for streaming ZIP writers.
   const d=await bytesAt(zip,e.end,Math.min(16,cdOffset-e.end),signal);let j=0;
   if(d.byteLength>=16&&u32(d,0)===0x08074b50)j=4;
   if(u32(d,j)!==e.crc||u32(d,j+4)!==e.compressed||u32(d,j+8)!==e.size)throw Error(BAD);
   e.end+=j+12;
  }else if(u32(h,14)!==e.crc||u32(h,18)!==e.compressed||u32(h,22)!==e.size)throw Error(BAD);
 }
 // Exactly these archive payloads, no overlapping or concealed local records.
 let offset=0;for(const e of [...entries].sort((a,b)=>a.offset-b.offset)){if(e.offset!==offset)throw Error(BAD);offset=e.end!;}
 if(offset!==cdOffset)throw Error(BAD);
 const extract=(name:Name)=>readEntry(zip,entries.find(e=>e.name===name)!,signal);
 const manifest=await extract('manifest.json'),signature=await extract('manifest.sig'),msi=await extract('ClubShell.msi');
 return {manifest,signature,msi};
}
