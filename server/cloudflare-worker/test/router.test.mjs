import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { webcrypto as crypto } from 'node:crypto';

const output = await build({ entryPoints:['src/router.ts'], bundle:true, write:false, format:'esm', platform:'neutral', target:'es2022' });
const { createRouter } = await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'));
const device = {
  MODE:'production', SURFACE:'device', DEVICE_HOST:'device.test.workers.dev', ADMIN_HOST:'admin.test.workers.dev',
  ADMIN_ORIGIN:'https://admin.test.workers.dev', ACCESS_ISSUER:'https://stage-test.cloudflareaccess.com', ACCESS_AUDIENCE:'app-aud',
  ACCESS_ALLOWED_EMAILS:'admin@example.invalid'
};
const admin={...device,SURFACE:'admin'};
let hits=0;
const route=async (request)=>{
  hits++;
  if (new URL(request.url).pathname === '/api/v1/admin/me') return new Response('inner denied',{status:401});
  return new Response('routed');
};
const base=createRouter([route]);
const get=(host,path,init)=>new Request('https://'+host+path,init);

test('device only routes exact public host and never allows admin path aliases or platform routes',async()=>{
  const before=hits;
  for(const path of ['/api/v1/admin/me','/API/V1/ADMIN/me','/api/v1/%61dmin/me','/api/v1/admin%2fme','/api/v1/platform/owners','/api/v1//admin/me']){
    const res=await base(get(device.DEVICE_HOST,path),device);
    assert.ok([400,404].includes(res.status),path);
  }
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/agents/register'),device)).status,404);
  assert.equal(hits,before);
  assert.equal((await base(get(device.DEVICE_HOST,'/api/v1/agents/register'),device)).status,200);
  assert.equal(hits,before+1);
});

test('admin surface refuses devices even with arbitrary Access header and denies browser Origin spoof',async()=>{
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/agents/register',{headers:{'Cf-Access-Jwt-Assertion':'fake'}}),admin)).status,404);
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/admin/me',{headers:{Origin:'https://evil.invalid'}}),admin)).status,403);
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/admin/me'),admin)).status,401);
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/admin/me',{headers:{'Cf-Access-Jwt-Assertion':'fake'}}),admin)).status,401);
});

test('local mode only accepts loopback HTTP, remains surface isolated',async()=>{
  const local={...admin,MODE:'local'};
  assert.equal((await base(new Request('http://127.0.0.1:8788/api/v1/admin/me'),local)).status,401);
  assert.equal((await base(new Request('http://127.0.0.1:8788/api/v1/agents/register'),local)).status,404);
  assert.equal((await base(get(admin.ADMIN_HOST,'/api/v1/admin/me'),local)).status,404);
});

test('Access requires valid signed JWT, issuer/audience/email/expiry and inner auth remains authoritative',async()=>{
  const keypair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk=await crypto.subtle.exportKey('jwk',keypair.publicKey);
  jwk.kid='local-test-key';
  const fetcher=async url=>{
    assert.equal(String(url),admin.ACCESS_ISSUER+'/cdn-cgi/access/certs');
    return Response.json({keys:[jwk]});
  };
  const router=createRouter([route],{fetcher});
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const sign=async override=>{
    const header=encode({alg:'RS256',kid:jwk.kid});
    const body=encode({iss:admin.ACCESS_ISSUER,aud:[admin.ACCESS_AUDIENCE],email:'admin@example.invalid',sub:'google-user',exp:Math.floor(Date.now()/1000)+120,...override});
    const unsigned=header+'.'+body;
    const signature=Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',keypair.privateKey,Buffer.from(unsigned))).toString('base64url');
    return unsigned+'.'+signature;
  };
  const req=token=>get(admin.ADMIN_HOST,'/api/v1/admin/me',{headers:{'Cf-Access-Jwt-Assertion':token}});
  const before=hits;
  for(const invalid of [{email:'other@example.invalid'},{aud:['wrong']},{iss:'https://other.cloudflareaccess.com'},{exp:1}]){
    assert.equal((await router(req(await sign(invalid)),admin)).status,401);
  }
  const valid=await sign({});
  const parts=valid.split('.');
  parts[1]=encode({iss:admin.ACCESS_ISSUER,aud:[admin.ACCESS_AUDIENCE],email:'admin@example.invalid',sub:'google-user',exp:Math.floor(Date.now()/1000)+9999});
  assert.equal((await router(req(parts.join('.')),admin)).status,401);
  assert.equal(hits,before);
  assert.equal((await router(req(valid),{...admin,ACCESS_ALLOWED_EMAILS:undefined})).status,401);
  const response=await router(req(valid),admin);
  assert.equal(response.status,401); assert.equal(await response.text(),'inner denied'); assert.equal(hits,before+1);
});

test('unexpected route errors do not leak request contents or exception message',async()=>{
  const router=createRouter([async()=>{throw Error('password-hidden-example')}]);
  const res=await router(get(device.DEVICE_HOST,'/api/v1/agents/register'),device);
  assert.equal(res.status,500); assert.ok(!(await res.text()).includes('password-hidden-example'));
  assert.ok(res.headers.get('x-server-time'));
});
