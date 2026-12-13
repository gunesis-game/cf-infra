/** An in-memory Cloudflare account behind a fetch function, also serving the registry. */
export class FakeCloudflare {
  readonly changes: string[] = [];
  readonly uploads: FormData[] = [];
  readonly scripts: { id: string; tag: string; tags: string[]; enabled: boolean }[] = [];
  readonly access: any[] = [];
  readonly namespaces: { id: string; title: string }[] = [];
  policies: object[] = [{
    id: 'p1', name: 'cf-infra-apps', decision: 'allow', include: [{ email: { email: 'a@example.test' } }], require: [{ login_method: { id: 'google' } }], exclude: [],
  }];
  subdomain = 'org';
  packages: Record<string, string> = {};

  readonly fetch = (async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.github.com') return Response.json(Object.keys(this.packages).map((name) => ({ name })));
    if (hostname === 'npm.pkg.github.com') {
      const version = this.packages[decodeURIComponent(pathname).split('/').at(-1) ?? ''];
      return Response.json({ 'dist-tags': { latest: version }, versions: { [version]: { dist: { integrity: `sha512-${version}` } } } });
    }
    const path = pathname.replace('/client/v4/accounts/acc', '');
    const method = init.method ?? 'GET';
    if (method !== 'GET') this.changes.push(`${method} ${path}`);
    const result = await this.#answer(method, path, init.body);
    return result === undefined
      ? Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 })
      : Response.json({ success: true, errors: [], result });
  }) as typeof fetch;

  /** The same methods as CloudflareApi, without its cost admission, so that tests can cover the writes. */
  async call(method: string, path: string, body?: object): Promise<any> {
    if (method !== 'GET') this.changes.push(`${method} ${path}`);
    return this.#answer(method, path, body && !(body instanceof FormData) ? JSON.stringify(body) : body);
  }

  async list(path: string): Promise<any[]> {
    return this.call('GET', path);
  }

  async #answer(method: string, path: string, body: unknown): Promise<unknown> {
    const json = typeof body === 'string' ? JSON.parse(body) : undefined;
    const [, name, part] = /^\/workers\/scripts\/([^/]+)(\/subdomain)?$/.exec(path) ?? [];
    const script = this.scripts.find(({ id }) => id === name);
    if (path === '/workers/scripts') return this.scripts;
    if (path === '/workers/subdomain') return { subdomain: this.subdomain };
    if (path === '/access/identity_providers') return [{ id: 'google', name: 'Google', type: 'google' }];
    if (path === '/access/policies') return this.policies;
    if (path === '/access/apps') return method === 'GET' ? this.access : this.#added(this.access, json);
    if (path === '/storage/kv/namespaces') return method === 'GET' ? this.namespaces : this.#added(this.namespaces, { ...json, id: 'n1' });
    if (part && script) {
      if (method === 'POST') script.enabled = json.enabled;
      return { enabled: script.enabled, previews_enabled: false };
    }
    if (method === 'PUT' && name) {
      this.uploads.push(body as FormData);
      const next = script ?? this.#added(this.scripts, { id: name, tag: `id-${name}`, tags: [], enabled: false });
      next.tags = (await this.metadata()).tags;
      return {};
    }
    return undefined;
  }

  async metadata(): Promise<Record<string, any>> {
    return JSON.parse(await (this.uploads.at(-1)?.get('metadata') as Blob).text());
  }

  #added<Item>(list: Item[], item: Item): Item {
    list.push(item);
    return item;
  }
}
