import { assertLiveAdmission } from '../scripts/cost-admission.ts';

/** Calls the Cloudflare API for one account, and fails on every answer that is not a success. Writes need cost admission. */
export class CloudflareApi {
  readonly #account: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(account: string, token: string, fetcher: typeof fetch) {
    this.#account = account;
    this.#token = token;
    this.#fetch = fetcher;
  }

  /** The path is relative to the account. Objects are sent as JSON. The files of a page need a token of their own. */
  async call(method: 'GET' | 'POST' | 'PUT', path: string, body?: object, token = this.#token): Promise<any> {
    if (method !== 'GET') assertLiveAdmission(method, path, body);
    return this.#request(method, `/accounts/${this.#account}${path}`, token, body);
  }

  /** Account custom domains do not include zone-level Worker routes. Refuse partial inventories. */
  async workerRoutes(zoneId: string): Promise<{ pattern: string; script?: string }[]> {
    const zones = await this.#request('GET', '/zones?account.id=' + encodeURIComponent(this.#account) + '&per_page=50&page=1', this.#token);
    if (!Array.isArray(zones) || !zones.length || zones.length > 50 ||
        new Set(zones.map(zone => zone.id)).size !== zones.length ||
        !zones.some(zone => zone.id === zoneId && zone.name === 'gunesis.net') ||
        zones.some(zone => !/^[a-f0-9]{32}$/.test(zone.id) || zone.account?.id !== this.#account)) {
      throw new Error('Incomplete registry zone inventory');
    }
    const routes = [];
    for (const zone of zones) {
      const page = await this.#request('GET', '/zones/' + zone.id + '/workers/routes', this.#token);
      if (!Array.isArray(page) || page.some(route => typeof route?.pattern !== 'string' || !route.pattern)) {
        throw new Error('Invalid Worker route inventory');
      }
      routes.push(...page);
    }
    return routes;
  }

  async #request(method: string, path: string, token: string, body?: object): Promise<any> {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    const form = body instanceof FormData;
    if (body && !form) headers['content-type'] = 'application/json';
    const response = await this.#fetch(`https://api.cloudflare.com/client/v4${path}`, {
      method,
      headers,
      body: form ? body : body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(form ? 5 * 60_000 : 30_000),
    });
    const answer = await response.json().catch(() => undefined) as { success?: boolean; errors?: { code: number; message: string }[]; result?: unknown; result_info?: { total_count?: number; total_pages?: number } } | undefined;
    if (response.ok && answer?.success === true) {
      const info = answer.result_info;
      if (path.startsWith('/zones?') && (!info || info.total_pages !== 1 || info.total_count !== (answer.result as unknown[])?.length)) {
        throw new Error('Incomplete registry zone inventory');
      }
      if ((path.endsWith('/workers/routes') || path.endsWith('/workers/domains') || path.endsWith('/workers/scripts')) && info &&
          ((info.total_pages ?? 1) > 1 || (info.total_count !== undefined && info.total_count !== (answer.result as unknown[])?.length))) {
        throw new Error('Incomplete Worker inventory');
      }
      return answer.result;
    }
    if (path.startsWith('/zones')) throw new Error(`Cloudflare zone inventory returned ${response.status}`);
    const errors = answer?.errors?.map(({ code, message }) => `${message} (${code})`).join('; ');
    const hint = response.status === 401 || response.status === 403 ? '; the cf-infra token may lack a permission, see "Setup" in README.md' : '';
    throw new Error(`Cloudflare: ${method} ${path.slice(('/accounts/' + this.#account).length)} returned ${response.status}: ${errors || 'no details'}${hint}`);
  }

  /** Follows the pages of a list. */
  async list(path: string, pageSize: number): Promise<any[]> {
    const items: any[] = [];
    for (let page = 1; ; page++) {
      const found = await this.call('GET', `${path}?per_page=${pageSize}&page=${page}`) as any[];
      items.push(...found);
      if (found.length < pageSize) return items;
    }
  }
}
