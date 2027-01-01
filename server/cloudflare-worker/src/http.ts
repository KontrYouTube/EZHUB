export class HttpError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
  }
}
export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  const h = new Headers(headers);
  h.set('content-type', 'application/json; charset=utf-8');
  return new Response(JSON.stringify(body), { status, headers: h });
}
export function problem(status: number, code: string, message: string, details?: unknown): Response {
  return json({ error: { code, message, details: details ?? null, traceId:crypto.randomUUID() } }, status);
}
export async function readJson<T>(request: Request, cap = 1024 * 1024): Promise<T> {
  const size=request.headers.get('content-length');
  if(size!==null&&/^\d+$/.test(size)&&Number(size)>cap)throw new HttpError(413,'validation','Request body too large');
  if(!request.body)throw new HttpError(400,'validation','Invalid JSON');
  const reader=request.body.getReader(),parts:Uint8Array[]=[];
  let total=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>cap){await reader.cancel().catch(()=>undefined);throw new HttpError(413,'validation','Request body too large');}
      parts.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(total);let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  try { return JSON.parse(new TextDecoder().decode(bytes)) as T; }
  catch { throw new HttpError(400, 'validation', 'Invalid JSON'); }
}
export function requireMethod(request: Request, expected: string): void {
  if (request.method !== expected) throw new HttpError(405, 'methodNotAllowed', 'Method not allowed');
}
/** Read only a bounded copy for device HMAC verification, leaving the original readable on success. */
export async function readSignedBody(request: Request, cap = 4 * 1024 * 1024): Promise<ArrayBuffer> {
  const size=request.headers.get('content-length');
  if(size!==null&&/^\d+$/.test(size)&&Number(size)>cap)
    throw new HttpError(413,'validation','Request body too large');
  if(!request.body)return new ArrayBuffer(0);
  const copy=request.clone();
  const reader=copy.body!.getReader(),parts:Uint8Array[]=[];
  let total=0;
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.byteLength>cap-total){
        // Cancel both branches, not just the cloned branch of the tee.
        // This request is being rejected, so the original body is no longer needed.
        await Promise.allSettled([reader.cancel(),request.body.cancel()]);
        throw new HttpError(413,'validation','Request body too large');
      }
      total+=value.byteLength;
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(total);
  let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  return bytes.buffer;
}

