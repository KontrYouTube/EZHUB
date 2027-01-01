import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {promises as fs} from 'node:fs';
import {resolve,relative,extname,join} from 'node:path';
const mode=process.argv[2], dir=resolve(process.argv[3]??'.'), staticRoot=resolve(process.argv[4]??'.');
const origin='http://127.0.0.1:8788', upstream='http://127.0.0.1:8787';
const sleep=ms=>new Promise(r=>setTimeout(r,ms)), methods=new Set(['GET','POST','PATCH','PUT','DELETE','HEAD']);
const maxBody=1024*1024, maxResponse=8*1024*1024;
const pick=(obj,names)=>Object.fromEntries(names.flatMap(k=>typeof obj[k]==='string'?[[k,obj[k]]]:[]));
const reqHeaders=['authorization','content-type','idempotency-key','if-none-match','accept'];
const respHeaders=['content-type','content-disposition','x-server-time','etag'];
const safePath=p=>typeof p==='string'&&p.length<4096&&/^\/api\/v1\/admin\//.test(p)&&!p.includes('\\')&&!/%2f|%5c/i.test(p)&&!p.includes('..')&&new URL(p,upstream).origin===upstream;
async function atomic(file,data){const tmp=file+'.tmp';await fs.writeFile(tmp,JSON.stringify(data),{flag:'wx'});await fs.rename(tmp,file);}
async function cleanup(p){try{await fs.unlink(p)}catch{}}
const idPattern=/^[a-f0-9-]{36}$/;
await fs.mkdir(dir,{recursive:true});
if(mode==='guest'){
 const inflight=new Set();
 async function processRequest(id){
  const reqFile=join(dir,id+'.req.json'),rspFile=join(dir,id+'.res.json');
  try{
   const q=JSON.parse(await fs.readFile(reqFile,'utf8'));await cleanup(reqFile);
   if(q.id!==id||!methods.has(q.method)||!safePath(q.path)||!Number.isFinite(q.expires)||Date.now()>q.expires||q.expires-Date.now()>45000) return;
   const body=Buffer.from(q.body??'','base64');if(body.length>maxBody) throw Error('Request too large');
   const headers=pick(q.headers??{},reqHeaders);headers.origin=origin;
   const response=await fetch(upstream+q.path,{method:q.method,headers,redirect:'error',signal:AbortSignal.timeout(25000),...(['GET','HEAD'].includes(q.method)?{}:{body})});
   const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>maxResponse)throw Error('Response too large');
   if(Date.now()<=q.expires)await atomic(rspFile,{id,status:response.status,headers:pick(Object.fromEntries(response.headers),respHeaders),body:bytes.toString('base64')});
  }catch{try{await atomic(rspFile,{id,status:502,headers:{'content-type':'application/json'},body:Buffer.from(JSON.stringify({error:{message:'Sandbox bridge request failed'}})).toString('base64')})}catch{}}
  finally{inflight.delete(id);}
 }
 console.log('Guest admin bridge ready');
 while(true){try{for(const file of await fs.readdir(dir)){if(!file.endsWith('.req.json'))continue;const id=file.slice(0,-9);if(!idPattern.test(id)||inflight.has(id)||inflight.size>=8)continue;inflight.add(id);void processRequest(id)}}catch{}await sleep(100);}
}else if(mode==='host'){
 const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.woff2':'font/woff2','.woff':'font/woff','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.webmanifest':'application/manifest+json','.jpg':'image/jpeg','.webp':'image/webp'};
 const cors={'access-control-allow-origin':origin,'access-control-allow-methods':'GET,POST,PATCH,PUT,DELETE,HEAD,OPTIONS','access-control-allow-headers':reqHeaders.join(', '),'access-control-expose-headers':respHeaders.join(', '),'cache-control':'no-store','vary':'Origin'};
 const fail=(res,code,message)=>res.writeHead(code,{...cors,'content-type':'application/json'}).end(JSON.stringify({error:{message}}));
 const api=createServer(async(req,res)=>{
  if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:8787'||(req.headers.origin&&req.headers.origin!==origin))return fail(res,403,'Local admin bridge only');
  if(!safePath(req.url))return fail(res,404,'Admin API only');
  if(req.method==='OPTIONS')return res.writeHead(204,cors).end();
  if(!methods.has(req.method))return fail(res,405,'Unsupported method');
  const id=randomUUID(),reqFile=join(dir,id+'.req.json'),rspFile=join(dir,id+'.res.json');
  try{
   const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>maxBody)return fail(res,413,'Request too large');chunks.push(c);}
   const expires=Date.now()+35000;
   await atomic(reqFile,{id,expires,method:req.method,path:req.url,headers:pick(req.headers,reqHeaders),body:Buffer.concat(chunks).toString('base64')});
   while(Date.now()<expires){
    let raw;try{raw=await fs.readFile(rspFile,'utf8')}catch(e){if(e.code!=='ENOENT')throw e;await sleep(100);continue;}
    const r=JSON.parse(raw);if(r.id!==id||!Number.isInteger(r.status)||r.status<200||r.status>599)throw Error('Invalid response');
    const bytes=Buffer.from(r.body??'','base64');if(bytes.length>maxResponse)throw Error('Response too large');
    res.writeHead(r.status,{...cors,...pick(r.headers??{},respHeaders)}).end(bytes);return;
   }
   fail(res,504,'The Windows Sandbox is unavailable or busy');
  }catch{if(!res.headersSent)fail(res,502,'Sandbox bridge unavailable');}
  finally{for(const f of [reqFile,rspFile,reqFile+'.tmp',rspFile+'.tmp'])await cleanup(f);}
 });
 const panel=createServer(async(req,res)=>{
  try{
   if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:8788'||!['GET','HEAD'].includes(req.method))return res.writeHead(403).end();
   const path=new URL(req.url,origin).pathname, f=resolve(staticRoot,'.'+(path==='/'?'/index.html':decodeURIComponent(path))), rel=relative(staticRoot,f);
   const publicAssets=new Set(['index.html','default-wallpaper.jpg','favicon.svg','favicon-32.png','apple-touch-icon.png','icon-192.png','icon-512.png','icon-maskable-512.png','manifest.webmanifest','Nunito-OFL.txt']);
   if(rel.startsWith('..')||rel.includes(':')||(!rel.startsWith('assets\\')&&!publicAssets.has(rel)))return res.writeHead(404).end();
   const bytes=await fs.readFile(f);
   res.writeHead(200,{'content-type':mime[extname(f)]??'application/octet-stream','cache-control':'no-store'}).end(bytes);
  }catch{res.writeHead(404).end();}
 });
 await Promise.all([new Promise((ok,fail)=>api.listen(8787,'127.0.0.1',ok).on('error',fail)),new Promise((ok,fail)=>panel.listen(8788,'127.0.0.1',ok).on('error',fail))]);
 console.log('Host admin panel: '+origin);
}else throw Error('Use host or guest');
