/** How people sign in. It says nothing about what they may do. Used by the setup of the account and by delivery. */
import { isDeepStrictEqual } from 'node:util';

export type Rule = { email: { email: string } } | { login_method: { id: string } };
export type Policy = { id: string; name: string; decision: string; include: Rule[]; require: Rule[]; exclude: Rule[]; reusable?: boolean };
export type Provider = { id: string; name: string; type: string };

export type App = { id: string; name: string; aud?: string; domain?: string; self_hosted_domains?: string[]; destinations?: { type: string; uri?: string }[] } & Record<string, unknown>;

/** Everything has an address under this domain. */
export const domain = 'gunesis.net';
/** For the page and the relay. */
export const host = `apps.${domain}`;
/** The name of both the policy and the application. */
export const name = 'cf-infra-apps';

/** Lets the launcher sign in from a user's computer. Access checks the policy again every 15 minutes, and Google after two weeks. */
const oauth = {
  enabled: true,
  dynamic_client_registration: { enabled: true, allow_any_on_localhost: false, allow_any_on_loopback: true, allowed_uris: [] },
  grant: { access_token_lifetime: '15m', session_duration: '336h' },
};

/** Never says which address is wrong: the logs of this repository are public. */
export function emails(input: string): string[] {
  const list = [...new Set(input.split(',').map((email) => email.trim().toLowerCase()))].sort();
  if (list.some((email) => !/^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email))) {
    throw new Error('expected one or more complete email addresses, separated by commas');
  }
  return list;
}

export function googleProvider(providers: Provider[]): Provider {
  const matches = providers.filter(({ name, type }) => name === 'Google' && type === 'google');
  if (matches.length !== 1 || !matches[0].id) throw new Error('Existing Google provider missing or ambiguous');
  return matches[0];
}

export function policyBody(name: string, allowlist: string[], googleId: string): Omit<Policy, 'id'> {
  if (!googleId || allowlist.length === 0) throw new Error('a policy needs the Google provider and at least one email address');
  return {
    name,
    decision: 'allow',
    include: allowlist.map((email) => ({ email: { email } })),
    require: [{ login_method: { id: googleId } }],
    exclude: [],
  };
}

export function sameRules(a: unknown[], b: unknown[]): boolean {
  const sorted = (rules: unknown[]) => rules.map((rule) => JSON.stringify(rule)).sort();
  return isDeepStrictEqual(sorted(a), sorted(b));
}

/** Whether a policy only allows explicit email addresses that signed in with Google. */
export function isManagedPolicy(policy: Policy, googleId: string): boolean {
  return policy.reusable !== false && policy.decision === 'allow'
    && Array.isArray(policy.include) && policy.include.length > 0
    && policy.include.every((rule) => Object.keys(rule).length === 1 && 'email' in rule && typeof rule.email?.email === 'string')
    && Array.isArray(policy.require) && sameRules(policy.require, [{ login_method: { id: googleId } }])
    && Array.isArray(policy.exclude) && policy.exclude.length === 0;
}

/** The application in front of our address. */
export function applicationBody(googleId: string, policyId: string) {
  return {
    name,
    type: 'self_hosted',
    domain: host,
    destinations: [{ type: 'public', uri: host }],
    allowed_idps: [googleId],
    auto_redirect_to_identity: true,
    policies: [{ id: policyId, precedence: 1 }],
    oauth_configuration: oauth,
  };
}

/** Whether an application covers any part of our address, also through a path or a wildcard. */
export function covers(app: App, target = host): boolean {
  const addresses = [app.domain, ...app.self_hosted_domains ?? [], ...(app.destinations ?? []).map(({ uri }) => uri)];
  return addresses.some((address) => {
    const name = address?.trim().toLowerCase().replace(/^https?:\/\//, '').split(/[/:]/)[0].replace(/\.$/, '');
    if (!name) return false;
    const pattern = name.split('*').map(part => RegExp.escape(part)).join('.*');
    return new RegExp(`^${pattern}$`).test(target);
  });
}

/** What is different from how the application should be. */
export function applicationDifferences(app: App, { policies, destinations, ...plain }: ReturnType<typeof applicationBody>): string[] {
  const wrong = Object.entries(plain).filter(([key, value]) => !contains(app[key], value)).map(([key]) => key);
  if (!isDeepStrictEqual((app.policies as { id: string }[] | undefined)?.map(({ id }) => id), policies.map(({ id }) => id))) wrong.push('policies');
  // Overrides could make a path public.
  const exact = app.destinations?.every((destination) => contains(destination, destinations[0]) && !(destination as { overrides?: unknown[] }).overrides?.length);
  if (exact === false || (app.destinations?.length ?? 1) !== 1) wrong.push('destinations');
  return wrong;
}

/** Whether `actual` has everything that `wanted` has. Cloudflare adds fields of its own, and leaves out empty lists. */
function contains(actual: any, wanted: any): boolean {
  if (Array.isArray(wanted)) return isDeepStrictEqual(actual ?? [], wanted);
  if (wanted === null || typeof wanted !== 'object') return actual === wanted;
  return Object.entries(wanted).every(([key, value]) => contains(actual?.[key], value));
}
