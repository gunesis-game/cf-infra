/**
 * Prepares the Cloudflare account: the domain, who may sign in, and Cloudflare Access in front of every address.
 * It uploads no Worker. Running it again only changes what differs.
 *
 * The logs of this repository are public, so nothing here prints an email address, not even in an error.
 */
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { emails, googleProvider, isManagedPolicy, policyBody, sameRules } from './access.ts';
import type { Policy, Provider } from './access.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
export type Call = (method: Method, path: string, body?: object) => Promise<any>;
type App = { id: string; name: string; domain?: string; self_hosted_domains?: string[]; destinations?: { type: string; uri?: string }[] } & Record<string, unknown>;

/** Everything has an address under this domain. */
export const domain = 'gunesis.net';
/** Half of the 50 users that Zero Trust includes for free. */
const maxUsers = 25;

/** The relay needs WebSockets. The others make sure that nobody signs in over an unencrypted or outdated connection. */
const zoneSettings = { websockets: 'on', always_use_https: 'on', min_tls_version: '1.2' };

/** Lets the launcher sign in from a user's computer. Access checks the policy again every 15 minutes, and Google after two weeks. */
const oauth = {
  enabled: true,
  dynamic_client_registration: { enabled: true, allow_any_on_localhost: false, allow_any_on_loopback: true, allowed_uris: [] },
  grant: { access_token_lifetime: '15m', session_duration: '336h' },
};

/** Whether `actual` has everything that `wanted` has. Cloudflare adds fields of its own, and leaves out empty lists. */
function contains(actual: any, wanted: any): boolean {
  if (Array.isArray(wanted)) return isDeepStrictEqual(actual ?? [], wanted);
  if (wanted === null || typeof wanted !== 'object') return actual === wanted;
  return Object.entries(wanted).every(([key, value]) => contains(actual?.[key], value));
}

/** Whether an application covers any part of a host name, also through a path or a wildcard. */
function covers(app: App, host: string): boolean {
  const addresses = [app.domain, ...app.self_hosted_domains ?? [], ...(app.destinations ?? []).map(({ uri }) => uri)];
  return addresses.some((address) => {
    const name = address?.replace(/^https?:\/\//, '').split(/[/:]/)[0].toLowerCase();
    if (!name) return false;
    const pattern = name.split('*').map((part) => part.replaceAll('.', '\\.')).join('.*');
    return new RegExp(`^${pattern}$`).test(host);
  });
}

export class CloudflareSetup {
  readonly #account: string;
  readonly #call: Call;
  readonly #log: (line: string) => void;
  #verifying = false;

  constructor(account: string, call: Call, log: (line: string) => void) {
    this.#account = account;
    this.#call = call;
    this.#log = log;
  }

  /** @param users who may use the apps. @param storeOwner who may run the store. Both are lists separated by commas. */
  async run(users: string, storeOwner: string): Promise<void> {
    const userList = this.#emails('ACCESS_USER_EMAILS', users);
    const ownerList = this.#emails('ACCESS_STORE_OWNER_EMAIL', storeOwner);
    if (userList.length > maxUsers) throw new Error(`ACCESS_USER_EMAILS has more than ${maxUsers} addresses, half of what is free`);
    if (ownerList.length !== 1) throw new Error('ACCESS_STORE_OWNER_EMAIL must be exactly one address');

    for (this.#verifying of [false, true]) {
      const zone = await this.#zone();
      const google = googleProvider(await this.#list<Provider>('identity_providers')).id;
      await this.#settings(zone);
      for (const [name, host, list] of [['cf-infra-apps', `apps.${domain}`, userList], ['cf-infra-store', `store.${domain}`, ownerList]] as const) {
        await this.#application(name, host, google, await this.#policy(name, list, google));
      }
    }
    this.#log('Checked: everything in Cloudflare is as it should be.');
  }

  #emails(secret: string, value: string): string[] {
    if (!value.trim()) throw new Error(`the repository secret ${secret} is not set`);
    try {
      return emails(value);
    } catch (error) {
      throw new Error(`${secret}: ${(error as Error).message}`);
    }
  }

  async #zone(): Promise<string> {
    const zones = await this.#call('GET', `/zones?name=${domain}&account.id=${this.#account}`) as { id: string; name: string; status: string }[];
    const zone = zones.find(({ name }) => name === domain);
    if (zone?.status !== 'active') throw new Error(`${domain} is not an active domain of this account, or the token may not read it (Zone: Read)`);
    return zone.id;
  }

  async #settings(zone: string): Promise<void> {
    for (const [name, value] of Object.entries(zoneSettings)) {
      const path = `/zones/${zone}/settings/${name}`;
      const current = await this.#call('GET', path);
      // A higher TLS version is stricter, so it stays.
      const right = name === 'min_tls_version' ? Number(current.value) >= Number(value) : current.value === value;
      if (!right) await this.#change('PATCH', path, { value }, `${domain}: ${name} is now ${value}`);
      else this.#unchanged(`${domain}: ${name} is right`);
    }
  }

  async #policy(name: string, allowlist: string[], google: string): Promise<string> {
    const body = policyBody(name, allowlist, google);
    const found = (await this.#list<Policy>('policies')).filter((policy) => policy.name === name);
    if (found.length === 0) {
      return (await this.#change('POST', this.#access('policies'), body, `policy ${name}: created with ${allowlist.length} people`)).id;
    }
    if (found.length > 1 || !isManagedPolicy(found[0], google)) {
      throw new Error(`the policy ${name} is not unique, or allows more than email addresses that sign in with Google; review it by hand`);
    }
    if (sameRules(found[0].include, body.include)) this.#unchanged(`policy ${name}: right, ${allowlist.length} people`);
    else await this.#change('PUT', this.#access(`policies/${found[0].id}`), body, `policy ${name}: now has ${allowlist.length} people`);
    return found[0].id;
  }

  async #application(name: string, host: string, google: string, policy: string): Promise<void> {
    const body = {
      name,
      type: 'self_hosted',
      domain: host,
      destinations: [{ type: 'public', uri: host }],
      allowed_idps: [google],
      auto_redirect_to_identity: true,
      policies: [{ id: policy, precedence: 1 }],
      oauth_configuration: oauth,
    };
    const found = (await this.#list<App>('apps')).filter((app) => app.name === name || covers(app, host));
    if (found.length === 0) {
      await this.#change('POST', this.#access('apps'), body, `${host}: protected`);
      return;
    }
    const [app] = found;
    if (found.length > 1 || app.name !== name || app.domain !== host || app.type !== 'self_hosted') {
      throw new Error(`another Access application uses the name ${name} or covers ${host}; review it by hand`);
    }
    const { policies, destinations, ...plain } = body;
    const wrong = Object.entries(plain).filter(([key, value]) => !contains(app[key], value)).map(([key]) => key);
    if (!isDeepStrictEqual((app.policies as { id: string }[] | undefined)?.map(({ id }) => id), [policy])) wrong.push('policies');
    // Overrides could make a path public.
    const exact = app.destinations?.every((destination) => contains(destination, destinations[0]) && !(destination as { overrides?: unknown[] }).overrides?.length);
    if (exact === false || (app.destinations?.length ?? 1) !== 1) wrong.push('destinations');
    if (wrong.length === 0) this.#unchanged(`${host}: protected`);
    else await this.#change('PUT', this.#access(`apps/${app.id}`), body, `${host}: corrected ${wrong.join(', ')}`);
  }

  /** Once everything has been set up, a change that is still needed means that Cloudflare did not do what was asked. */
  async #change(method: Method, path: string, body: object, done: string): Promise<any> {
    if (this.#verifying) throw new Error(`Cloudflare accepted the setup, but does not show it afterwards. Still needed: ${done}`);
    const result = await this.#call(method, path, body);
    this.#log(`Changed  ${done}`);
    return result;
  }

  #unchanged(line: string): void {
    if (!this.#verifying) this.#log(`No change  ${line}`);
  }

  #access(path: string): string {
    return `/accounts/${this.#account}/access/${path}`;
  }

  async #list<Item>(path: string): Promise<Item[]> {
    const items: Item[] = [];
    for (let page = 1; ; page++) {
      const found = await this.#call('GET', `${this.#access(path)}?per_page=100&page=${page}`) as Item[];
      items.push(...found);
      if (found.length < 100) return items;
    }
  }
}

/** Reports only status and error codes, because an error message of Cloudflare could repeat what was sent. */
function cloudflare(token: string): Call {
  return async (method, path, body) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    const answer = await response.json().catch(() => undefined) as { success?: boolean; errors?: { code: number }[]; result?: unknown } | undefined;
    if (response.ok && answer?.success === true) return answer.result;
    const hint = response.status === 401 || response.status === 403 ? '; the cf-infra token lacks a permission, see "Setup" in README.md' : '';
    const what = path.replace(/\?.*/, '').replaceAll(/\/[0-9a-f-]{32,36}(?=\/|$)/g, '');
    throw new Error(`Cloudflare: ${method} ${what} returned ${response.status}, codes ${answer?.errors?.map(({ code }) => code).join(', ') || 'none'}${hint}`);
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { CF_ACCOUNT_ID = '', CF_INFRA_TOKEN = '', ACCESS_USER_EMAILS = '', ACCESS_STORE_OWNER_EMAIL = '' } = process.env;
  if (!/^[a-f0-9]{32}$/.test(CF_ACCOUNT_ID) || !CF_INFRA_TOKEN) throw new Error('CF_ACCOUNT_ID and CF_INFRA_TOKEN are required');
  await new CloudflareSetup(CF_ACCOUNT_ID, cloudflare(CF_INFRA_TOKEN), console.log).run(ACCESS_USER_EMAILS, ACCESS_STORE_OWNER_EMAIL);
}
