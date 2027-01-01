import { HttpError, json, problem } from './http';
import type { Env, RouteHandler } from './env';
import { applicationLogin } from './env';

const accessHeader = 'Cf-Access-Jwt-Assertion';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const corsHeaders = 'authorization, content-type, x-timestamp, x-signature, x-user-token, x-club-key, idempotency-key, if-none-match';
const jwks = new Map<string, { until: number; keys: JsonWebKey[] }>();
export interface RouterOptions {
  fetcher?: typeof fetch;
  authorizeOperator?: (request:Request,env:Env)=>Promise<unknown>;
  // Test-only dependency injection; production index never supplies a bypass.
}

function decode64(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('base64url');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), c => c.charCodeAt(0));
}
function decodeJson(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(decode64(value)));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid JWT');
  return parsed as Record<string, unknown>;
}
function issuerValue(env: Env): URL {
  const issuer = new URL(env.ACCESS_ISSUER ?? '');
  if (issuer.protocol !== 'https:' || !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer.hostname) ||
      issuer.username || issuer.password || issuer.port || issuer.pathname !== '/' || issuer.search || issuer.hash) {
    throw new Error('invalid Access issuer');
  }
  return issuer;
}
async function accessKeys(issuer: URL, fetcher: typeof fetch, refresh = false): Promise<JsonWebKey[]> {
  const cached = jwks.get(issuer.origin);
  if (!refresh && cached && cached.until > Date.now()) return cached.keys;
  const response = await fetcher(new URL('/cdn-cgi/access/certs', issuer), { redirect: 'error' });
  if (!response.ok) throw new Error('Access certificates unavailable');
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object' || !('keys' in result) || !Array.isArray(result.keys)) throw new Error('Access certificates invalid');
  const keys = result.keys.filter((key): key is JsonWebKey => !!key && typeof key === 'object' && key.kty === 'RSA');
  if (!keys.length) throw new Error('Access certificates unavailable');
  jwks.set(issuer.origin, { keys, until: Date.now() + 300_000 });
  return keys;
}
export async function verifyAccess(request: Request, env: Env, fetcher: typeof fetch = fetch): Promise<boolean> {
  try {
    const issuer = issuerValue(env);
    if (!env.ACCESS_AUDIENCE || !env.ACCESS_ALLOWED_EMAILS) return false;
    const token = request.headers.get(accessHeader);
    if (!token || token.length > 16_384) return false;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
    const [encodedHeader, encodedClaims, encodedSignature] = parts as [string,string,string];
    const header = decodeJson(encodedHeader);
    const claims = decodeJson(encodedClaims);
    const now = Math.floor(Date.now() / 1000);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' ||
        claims.iss !== issuer.origin || typeof claims.exp !== 'number' ||
        claims.exp <= now || (typeof claims.nbf === 'number' && claims.nbf > now + 10) ||
        !Array.isArray(claims.aud) || !claims.aud.includes(env.ACCESS_AUDIENCE) ||
        typeof claims.email !== 'string' || !claims.email || typeof claims.sub !== 'string' || !claims.sub) return false;
    const allowed = env.ACCESS_ALLOWED_EMAILS.split(',').map(email => email.trim().toLowerCase()).filter(Boolean);
    if (!allowed.includes(claims.email.toLowerCase())) return false;
    const find = (keys: JsonWebKey[]) => keys.find(k => (k as JsonWebKey & {kid?: string}).kid === header.kid);
    // Unknown key IDs may be malicious; do not refetch per bad token. Cache expiry handles rotation.
    const key = find(await accessKeys(issuer, fetcher));
    if (!key) return false;
    const publicKey = await crypto.subtle.importKey('jwk', key, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, decode64(encodedSignature), new TextEncoder().encode(encodedHeader + '.' + encodedClaims));
  } catch { return false; }
}
function hostMatches(url: URL, env: Env): boolean {
  if (env.MODE === 'local') return url.protocol === 'http:' && loopback.has(url.hostname);
  if (env.MODE !== 'production' || url.protocol !== 'https:') return false;
  const expected = env.SURFACE === 'admin' ? env.ADMIN_HOST : env.DEVICE_HOST;
  if (!expected || expected.endsWith('.invalid') || expected.includes('/') || expected.includes(':')) return false;
  return url.hostname.toLowerCase() === expected.toLowerCase();
}
function adminPath(path: string): boolean {
  // Decode only for classification; handlers receive original raw URL for HMAC verification.
  try {
    const segments = decodeURIComponent(path).toLowerCase().split('/');
    return segments[1] === 'api' && segments[2] === 'v1' && segments[3] === 'admin';
  } catch { return false; }
}
function platformPath(path: string): boolean {
  try {
    const decoded = decodeURIComponent(path).toLowerCase();
    return /^\/api\/v1\/(platform|publisher)(\/|$)/.test(decoded);
  } catch { return true; }
}
function secureHeaders(response: Response, origin?: string, publicAdmin=false): Response {
  // 101 must retain Cloudflare WebSocket response and socket; reconstructing would break the upgrade.
  if (response.status === 101) return response;
  const headers = new Headers(response.headers);
  headers.set('cache-control','no-store');
  if (!headers.has('x-server-time')) headers.set('x-server-time',new Date().toISOString());
  headers.set('x-content-type-options','nosniff');
  headers.set('x-frame-options','DENY');
  headers.set('referrer-policy','no-referrer');
  if(publicAdmin){
    headers.set('strict-transport-security','max-age=31536000');
    headers.set('content-security-policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; media-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  }
  if (origin) {
    headers.set('access-control-allow-origin',origin);
    headers.set('access-control-allow-headers',corsHeaders);
    headers.set('access-control-allow-methods','GET, POST, PUT, PATCH, DELETE, OPTIONS');
    headers.append('vary','Origin');
  }
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}
export function createRouter(routes: RouteHandler[], options: RouterOptions = {}) {
  return async function handle(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    let origin: string | undefined;
    const finish = (r: Response) => secureHeaders(r,origin,env.SURFACE==='admin'&&applicationLogin(env));
    try {
      const url = new URL(request.url);
      if ((env.SURFACE !== 'device' && env.SURFACE !== 'admin') || !hostMatches(url,env)) return finish(problem(404,'notFound','Not found'));
      // Reject path aliases to avoid treating encoded/duplicated/case-varied administrative paths as device routes.
      if (/%2f|%5c|\\|\/\//i.test(url.pathname)) return finish(problem(400,'validation','Invalid path'));
      if (url.pathname === '/health') return finish(json({ status:'ok',surface:env.SURFACE }));
      if (platformPath(url.pathname)) return finish(problem(404,'notFound','Not found'));
      const isAdmin = env.SURFACE === 'admin';
      const requestOrigin = request.headers.get('origin');
      if (requestOrigin) {
        if (isAdmin && (requestOrigin === env.ADMIN_ORIGIN || (env.MODE === 'local' && requestOrigin === url.origin))) origin = requestOrigin;
        else return finish(problem(403,'forbidden','Origin not allowed'));
      }
      if (!isAdmin && adminPath(url.pathname)) return finish(problem(404,'notFound','Not found'));
      if (isAdmin && !adminPath(url.pathname)) {
        if ((request.method !== 'GET' && request.method !== 'HEAD') || url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) {
          return finish(problem(404,'notFound','Not found'));
        }
        if (env.MODE === 'production' && !applicationLogin(env) && !(await verifyAccess(request,env,options.fetcher))) return finish(problem(401,'unauthorized','Cloudflare Access required'));
        if(applicationLogin(env)&&!(url.pathname==='/'||url.pathname==='/index.html'||url.pathname.startsWith('/assets/')||['/sw.js','/manifest.webmanifest','/default-wallpaper.jpg','/Nunito-OFL.txt','/favicon.svg','/favicon-32.png','/apple-touch-icon.png','/icon-192.png','/icon-512.png','/icon-maskable-512.png'].includes(url.pathname)))return finish(problem(404,'notFound','Not found'));
        return env.ASSETS ? finish(await env.ASSETS.fetch(request)) : finish(problem(404,'notFound','Not found'));
      }
      if (isAdmin && request.method === 'OPTIONS' && origin) return finish(new Response(null,{status:204}));
      if (isAdmin && env.MODE === 'production' && !applicationLogin(env) && !(await verifyAccess(request,env,options.fetcher))) return finish(problem(401,'unauthorized','Cloudflare Access required'));
      if(isAdmin&&applicationLogin(env)){
        if(!['GET','HEAD'].includes(request.method)&&requestOrigin!==env.ADMIN_ORIGIN)return finish(problem(403,'forbidden','Origin required'));
        const login=request.method==='POST'&&url.pathname==='/api/v1/admin/private-login';
        const bootstrapStatus=request.method==='GET'&&url.pathname==='/api/v1/admin/private-bootstrap';
        if(!login&&!bootstrapStatus){
          if(!options.authorizeOperator)return finish(problem(401,'unauthorized','Application login required'));
          await options.authorizeOperator(request,env);
        }
      }
      for (const route of routes) {
        const response = await route(request, env, ctx);
        if (response) return finish(response);
      }
      return finish(problem(404,'notFound','Not found'));
    } catch (error) {
      if (error instanceof Response) return finish(error);
      if (error instanceof HttpError) return finish(problem(error.status,error.code,error.message,error.details));
      // No raw URLs, passwords, tokens, request body or error messages enter logs.
      console.error('ClubShell route failed', { surface: env.SURFACE, method:request.method, errorType: error instanceof Error ? error.name : 'unknown' });
      return finish(problem(500,'internal','Internal server error'));
    }
  };
}
