import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { FakeGoogle } from '../fake-google.ts';

/** Keeps cookies per host name and follows redirects, as a browser does when the user opens an address. */
export class FakeBrowser {
  readonly #cookies = new Map<string, Map<string, string>>();
  readonly #google: FakeGoogle | undefined;

  /** `google` is where the user agrees to Google Drive. */
  constructor(google?: FakeGoogle) {
    this.#google = google;
  }

  /** Returns the last answer, and its address. */
  async open(address: string): Promise<{ status: number; headers: IncomingHttpHeaders; text: string; address: string }> {
    let url = new URL(address);
    for (let count = 0; count < 10; count++) {
      if (url.hostname === 'accounts.google.com') {
        if (this.#google === undefined) throw new Error('this browser cannot reach Google');
        url = new URL(this.#google.consent(url));
        continue;
      }
      const answer = await this.send(url.href, { headers: { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } });
      if (answer.headers.location === undefined) return { ...answer, address: url.href };
      url = new URL(answer.headers.location, url);
    }
    throw new Error(`${address} redirects without end`);
  }

  /** Sends one request. A `cookie` header replaces the cookies that it has. */
  async send(
    address: string,
    { method = 'GET', headers = {}, body }: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
  ): Promise<{ status: number; headers: IncomingHttpHeaders; text: string }> {
    const url = new URL(address);
    const cookies = this.#cookies.get(url.hostname) ?? new Map<string, string>();
    this.#cookies.set(url.hostname, cookies);
    const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    // Not every system finds names below localhost, but browsers do.
    const options = { host: '127.0.0.1', port: url.port, path: `${url.pathname}${url.search}`, method, headers: { host: url.host, ...(cookie ? { cookie } : {}), ...headers } };
    return new Promise((resolve, reject) => {
      const sent = request(options, async (response) => {
        let text = '';
        try {
          for await (const part of response) text += part;
        } catch (error) {
          return reject(error);
        }
        for (const line of response.headers['set-cookie'] ?? []) {
          const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
          cookies.set(name, value);
        }
        resolve({ status: response.statusCode!, headers: response.headers, text });
      });
      sent.on('error', reject);
      sent.end(body);
    });
  }
}
