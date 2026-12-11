import type { Identity } from "./contract.ts";

type Claims = Record<string, unknown>;
type PublicKey = JsonWebKey & { kid: string };
export interface AccessConfig {
  readonly issuer: string;
  readonly audience: string;
  readonly serviceClients?: readonly string[];
}
interface Options {
  fetcher?: typeof fetch;
  now?: () => number;
}
const TTL = 3600_000;
const RETRY = 60_000;
const ALGORITHM = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

function invalid(): never { throw new Error("Invalid Access token"); }
function bytes(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) invalid();
  return Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
}
function json(s: string): Claims {
  const v = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes(s)));
  if (!v || typeof v !== "object" || Array.isArray(v)) invalid();
  return v;
}
function nonempty(v: unknown): v is string { return typeof v === "string" && v.length > 0; }
function numeric(v: unknown): v is number { return typeof v === "number" && Number.isSafeInteger(v); }

export function createAccessVerifier(config: AccessConfig, options: Options = {}) {
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(config.issuer) || !nonempty(config.audience)) throw new Error("Invalid Access configuration");
  const issuer = config.issuer, audience = config.audience;
  const services = new Set(config.serviceClients ?? []);
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? Date.now;
  let keys = new Map<string, CryptoKey>();
  let expires = 0, lastAttempt = -Infinity;
  let pending: Promise<void> | undefined;
  async function refresh() {
    if (pending) return pending;
    if (now() - lastAttempt < RETRY) return;
    lastAttempt = now();
    pending = (async () => {
      const response = await fetcher(issuer + "/cdn-cgi/access/certs", {redirect:"error",signal:AbortSignal.timeout(5000)});
      if (!response.ok) throw new Error("Access keys unavailable");
      const data = await response.json() as {keys?: PublicKey[]};
      if (!Array.isArray(data.keys) || data.keys.length < 1 || data.keys.length > 8) throw new Error("Invalid Access keys");
      const next = new Map<string,CryptoKey>();
      for (const key of data.keys) {
        if (!nonempty(key.kid) || key.kty !== "RSA" || key.alg !== "RS256" || (key.use && key.use !== "sig") || !nonempty(key.n) || !nonempty(key.e) || next.has(key.kid)) throw new Error("Invalid Access key");
        next.set(key.kid, await crypto.subtle.importKey("jwk", key, ALGORITHM, false, ["verify"]));
      }
      keys = next; expires = now() + TTL;
    })().finally(() => { pending = undefined; });
    return pending;
  }
  return Object.freeze({
    async verify(request: Request): Promise<Identity | null> {
      try {
        const token = request.headers.get("Cf-Access-Jwt-Assertion");
        if (!token || token.length > 16384) invalid();
        const parts = token.split(".");
        if (parts.length !== 3) invalid();
        const [head, body, signature] = parts;
        const header = json(head), claims = json(body);
        if (header.alg !== "RS256" || !nonempty(header.kid) || header.crit !== undefined) invalid();
        const seconds = Math.floor(now()/1000);
        if (claims.type !== "app" || claims.iss !== issuer ||
          !Array.isArray(claims.aud) || !claims.aud.every(nonempty) || !claims.aud.includes(audience) ||
          !numeric(claims.exp) || claims.exp <= seconds ||
          (claims.nbf !== undefined && (!numeric(claims.nbf) || claims.nbf > seconds))) invalid();
        if (now() >= expires || !keys.has(header.kid)) await refresh();
        const key = keys.get(header.kid);
        if (!key || now() >= expires) invalid();
        if (!await crypto.subtle.verify(ALGORITHM, key, bytes(signature), new TextEncoder().encode(head+"."+body))) invalid();
        const checked = Math.floor(now()/1000);
        if (claims.exp <= checked || (numeric(claims.nbf) && claims.nbf > checked)) invalid();
        if (claims.sub === "" && nonempty(claims.common_name) && services.has(claims.common_name)) {
          return Object.freeze({kind:"service",clientId:claims.common_name,expiresAt:claims.exp});
        }
        if (!nonempty(claims.sub) || !nonempty(claims.email) || claims.common_name !== undefined) invalid();
        const groups = Array.isArray(claims.groups) && claims.groups.every(nonempty) ? [...claims.groups] : [];
        return Object.freeze({kind:"user",subject:claims.sub,email:claims.email,groups:Object.freeze(groups),expiresAt:claims.exp});
      } catch { return null; }
    }
  });
}

/** Do not pass Access assertions, service credentials or Access cookies to plugins. */
export function stripAccessCredentials(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (name.startsWith("cf-access-") || name === "cf-authorization") headers.delete(name);
  }
  const cookie = headers.get("cookie");
  if (cookie !== null) {
    const remaining = cookie.split(";").filter(part => !/^\s*CF_Authorization\s*=/i.test(part)).join(";").trim();
    if (remaining) headers.set("cookie",remaining); else headers.delete("cookie");
  }
  return new Request(request,{headers});
}
