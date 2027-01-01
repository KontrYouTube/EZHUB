import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

test('Worker runtime supports original 210000-iteration PBKDF2-SHA256', async()=>{
 const m=new Miniflare(convertV4MiniflareOptions({workers:[{name:"auth",modules:true, compatibilityDate:'2025-01-01',script:`export default {async fetch(){try{const k=await crypto.subtle.importKey('raw',new TextEncoder().encode('test'),'PBKDF2',false,['deriveBits']);const h=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(16),iterations:210000},k,256);return new Response(Array.from(new Uint8Array(h)).map(x=>x.toString(16).padStart(2,'0')).join(''))}catch(e){return new Response(e.name+': '+e.message,{status:503})}}}`}]}));
 try{const r=await m.dispatchFetch('http://localhost/');const body=await r.text(); assert.equal(r.status,200,body);assert.equal(body.length,64);}finally{await m.dispose()}
});
