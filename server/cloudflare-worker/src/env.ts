// All secrets are injected via Wrangler secret bindings; never declare their values in wrangler.jsonc.
export interface Env {
  DB: D1Database;
  HUB: DurableObjectNamespace;
  ASSETS?: Fetcher;
  UPDATE_KV?: KVNamespace;
  UPDATE_PUBLIC_KEY?: string;
  // Optional second public SPKI and exact SHA-256 pin; absent means single-publisher mode.
  UPDATE_SECONDARY_PUBLIC_KEY?: string;
  UPDATE_SECONDARY_KEY_ID?: string;
  UPDATE_INSTALL_ENABLED?: '1';
  UPDATE_RETENTION_ENABLED?: '1';
  SURFACE: 'device' | 'admin';
  MODE: 'production' | 'local';
  PRIVATE_FEATURES?: '1';
  FLEXIBLE_ACCOUNTS?: '1';
  PRIVATE_USAGE?: '1';
  CASHIERS_ENABLED?: '1';
  ADMIN_LOGIN_MODE?: 'access' | 'application';
  DEVICE_HOST: string;
  ADMIN_HOST: string;
  ADMIN_ORIGIN: string;
  CLUB_ID: string;
  CLUB_KEY_HASH: string;
  JWT_PRIVATE_KEY: string;
  JWT_PUBLIC_KEY: string;
  OWNER_PIN_HASH?: string;
  AUTH?: RateLimit;
  AUTH_CRYPTO?: DurableObjectNamespace;
  // Cloudflare Access application audience and trusted team domain (Cloudflare Access JWT, not Google ID token).
  ACCESS_AUDIENCE?: string;
  ACCESS_ISSUER?: string;
  ACCESS_ALLOWED_EMAILS?: string;
}
export type RouteHandler = (request: Request, env: Env, ctx?: ExecutionContext) => Promise<Response | null>;

/** Never use MODE=local for production features or public login. */
export const privateFeatures=(env:Env)=>env.MODE==='local'||env.PRIVATE_FEATURES==='1';
export const flexibleAccounts=(env:Env)=>env.MODE==='local'||env.FLEXIBLE_ACCOUNTS==='1';
export const usageEnabled=(env:Env)=>env.MODE==='local'||env.PRIVATE_USAGE==='1';
export const cashiersEnabled=(env:Env)=>env.CASHIERS_ENABLED==='1';
export const applicationLogin=(env:Env)=>env.MODE==='production'&&env.ADMIN_LOGIN_MODE==='application';