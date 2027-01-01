import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const compiled=await build({entryPoints:['src/http.ts'],bundle:true,write:false,format:'esm',platform:'node'});
const {readSignedBody}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));

test('signed body leaves the original bytes unchanged and accepts an empty GET',async()=>{
  const bytes=new Uint8Array([0,128,255,8]);
  const req=new Request('https://example.invalid/device',{method:'POST',body:bytes});
  assert.deepEqual(new Uint8Array(await readSignedBody(req,4)),bytes);
  assert.deepEqual(new Uint8Array(await req.arrayBuffer()),bytes);
  assert.equal((await readSignedBody(new Request('https://example.invalid/device'))).byteLength,0);
});

test('signed body rejects claimed oversize before reading',async()=>{
  const req=new Request('https://example.invalid/device',{method:'POST',headers:{'content-length':'9'},body:'ok'});
  await assert.rejects(readSignedBody(req,8),e=>e.status===413);
  assert.equal(req.bodyUsed,false);
});

test('signed body rejects streaming oversize without waiting for EOF, even with understated content length',{timeout:3000},async()=>{
  let produced=0,cancelled=false;
  const body=new ReadableStream({
    pull(controller){produced++; controller.enqueue(new Uint8Array(2));},
    cancel(){cancelled=true;}
  });
  const req=new Request('https://example.invalid/device',{method:'POST',body,duplex:'half',headers:{'content-length':'2'}});
  await assert.rejects(readSignedBody(req,4),e=>e.status===413);
  assert.ok(produced<16,'the oversized stream was not drained');
  assert.ok(cancelled,'the source stream was cancelled');
});

