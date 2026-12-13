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
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    const form = body instanceof FormData;
    if (body && !form) headers['content-type'] = 'application/json';
    const response = await this.#fetch(`https://api.cloudflare.com/client/v4/accounts/${this.#account}${path}`, {
      method,
      headers,
      body: form ? body : body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(form ? 5 * 60_000 : 30_000),
    });
    const answer = await response.json().catch(() => undefined) as { success?: boolean; errors?: { code: number; message: string }[]; result?: unknown } | undefined;
    if (answer?.success === true) return answer.result;
    const errors = answer?.errors?.map(({ code, message }) => `${message} (${code})`).join('; ');
    const hint = response.status === 401 || response.status === 403 ? '; the cf-infra token may lack a permission, see "Setup" in README.md' : '';
    throw new Error(`Cloudflare: ${method} ${path} returned ${response.status}: ${errors || 'no details'}${hint}`);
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
