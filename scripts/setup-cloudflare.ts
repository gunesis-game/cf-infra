/**
 * Prepares the Cloudflare account: the domain, who may sign in, and Cloudflare Access in front of the address.
 * It uploads no Worker. Running it again only changes what differs.
 *
 * The logs of this repository are public, so nothing here prints an email address, not even in an error.
 */
import { pathToFileURL } from 'node:url';
import { applicationBodies, applicationDifferences, covers, domain, emails, googleProvider, host, isManagedPolicy, name, policyBody, returnAddresses, sameRules } from './access.ts';
import type { App, Policy, Provider } from './access.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH';
export type Call = (method: Method, path: string, body?: object) => Promise<any>;

/** Half of the 50 users that Zero Trust includes for free. */
const maxUsers = 25;

/** The relay needs WebSockets. The others make sure that nobody signs in over an unencrypted or outdated connection. */
const zoneSettings = { websockets: 'on', always_use_https: 'on', min_tls_version: '1.2' };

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

  /**
   * @param users who may sign in, separated by commas.
   * @param addresses where programs on the internet may send them back to, separated by commas. Can be empty.
   */
  async run(users: string, addresses: string): Promise<void> {
    const allowlist = this.#emails(users);
    const allowed = this.#returnAddresses(addresses);
    if (allowlist.length > maxUsers) throw new Error(`ACCESS_USER_EMAILS has more than ${maxUsers} addresses, half of what is free`);

    for (this.#verifying of [false, true]) {
      const zone = await this.#zone();
      const google = googleProvider(await this.#list<Provider>('identity_providers')).id;
      await this.#settings(zone);
      await this.#applications(google, await this.#policy(allowlist, google), allowed);
    }
    this.#log('Checked: everything in Cloudflare is as it should be.');
  }

  #emails(value: string): string[] {
    if (!value.trim()) throw new Error('the repository secret ACCESS_USER_EMAILS is not set');
    try {
      return emails(value);
    } catch (error) {
      throw new Error(`ACCESS_USER_EMAILS: ${(error as Error).message}`);
    }
  }

  #returnAddresses(value: string): string[] {
    try {
      return returnAddresses(value);
    } catch (error) {
      throw new Error(`ACCESS_RETURN_ADDRESSES: ${(error as Error).message}`);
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

  async #policy(allowlist: string[], google: string): Promise<string> {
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

  async #applications(google: string, policy: string, allowed: string[]): Promise<void> {
    const bodies = applicationBodies(google, policy, allowed);
    const found = (await this.#list<App>('apps')).filter((app) => bodies.some(({ name }) => name === app.name) || covers(app));
    const own = bodies.map((body) => found.filter((app) => app.name === body.name && app.domain === body.domain && app.type === body.type));
    // Before anything changes.
    if (own.some(({ length }) => length > 1) || own.flat().length < found.length) {
      throw new Error(`another Access application uses a name of ours or covers ${host}; review it by hand`);
    }
    for (const [index, body] of bodies.entries()) {
      const [app] = own[index];
      const wrong = app === undefined ? [] : applicationDifferences(app, body);
      if (app === undefined) await this.#change('POST', this.#access('apps'), body, `${body.domain}: protected`);
      else if (wrong.length === 0) this.#unchanged(`${body.domain}: protected`);
      else await this.#change('PUT', this.#access(`apps/${app.id}`), body, `${body.domain}: corrected ${wrong.join(', ')}`);
    }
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
  const { CF_ACCOUNT_ID = '', CF_INFRA_TOKEN = '', ACCESS_USER_EMAILS = '', ACCESS_RETURN_ADDRESSES = '' } = process.env;
  if (!/^[a-f0-9]{32}$/.test(CF_ACCOUNT_ID) || !CF_INFRA_TOKEN) throw new Error('CF_ACCOUNT_ID and CF_INFRA_TOKEN are required');
  await new CloudflareSetup(CF_ACCOUNT_ID, cloudflare(CF_INFRA_TOKEN), console.log).run(ACCESS_USER_EMAILS, ACCESS_RETURN_ADDRESSES);
}
