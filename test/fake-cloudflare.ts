import { applicationBodies } from '../scripts/access.ts';

type File = { content: string; type: string };
type Version = { metadata: Record<string, any>; modules: Map<string, string>; files: Map<string, File> };
type Manifest = Record<string, { hash: string; size: number }>;

/** An in-memory Cloudflare account after the Setup Cloudflare workflow, behind a fetch function that also serves the registry. */
export class FakeCloudflare {
  readonly changes: string[] = [];
  /** What the Worker of the page was at each upload. */
  readonly versions: Version[] = [];
  readonly scripts: { id: string; tags: string[]; enabled: boolean; previews_enabled: boolean }[] = [];
  /** What the Worker of the relay was at each upload. */
  readonly relays: Omit<Version, 'files'>[] = [];
  domains: { hostname: string; service: string; enabled: boolean; previews_enabled: boolean }[] = [];
  access: any[] = applicationBodies('google', 'p1', ['https://program.test/back']).map((body, index) => ({ id: `a${index + 1}`, aud: `tag${index + 1}`, ...body }));
  policies: object[] = [{
    id: 'p1', name: 'cf-infra-apps', decision: 'allow', include: [{ email: { email: 'a@example.test' } }], require: [{ login_method: { id: 'google' } }], exclude: [],
  }];
  /** The latest version of each package. Version 1.0.0 stays in the registry. */
  packages: Record<string, string> = {};
  /** A change that Cloudflare refuses. */
  refuse: string | undefined;
  readonly #uploaded = new Map<string, File>();
  readonly #sessions = new Map<string, Manifest>();

  readonly fetch = (async (url: string, init: RequestInit = {}) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === 'api.github.com') return Response.json(Object.keys(this.packages).map((name) => ({ name })));
    if (hostname === 'npm.pkg.github.com') {
      const version = this.packages[decodeURIComponent(pathname).split('/').at(-1) ?? ''];
      const versions = [version, '1.0.0'].map((one) => [one, { dist: { integrity: `sha512-${one}` } }]);
      return Response.json({ 'dist-tags': { latest: version }, versions: Object.fromEntries(versions) });
    }
    const result = await this.call(init.method ?? 'GET', pathname.replace('/client/v4/accounts/acc', ''), init.body);
    return result === undefined
      ? Response.json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, { status: 403 })
      : Response.json({ success: true, errors: [], result });
  }) as typeof fetch;

  /** The same methods as CloudflareApi, without its cost admission, so that tests can cover the writes. */
  async call(method: string, path: string, body?: any, token?: string): Promise<any> {
    const change = `${method} ${path}`;
    if (change === this.refuse) throw new Error('refused');
    if (method !== 'GET') this.changes.push(change);
    const script = this.scripts.find(({ id }) => id === path.split('/')[3]);
    switch (change) {
      case 'GET /workers/scripts': return this.scripts;
      case 'GET /workers/domains': return this.domains;
      case 'PUT /workers/domains': return this.domains.push(body);
      case 'GET /access/identity_providers': return [{ id: 'google', name: 'Google', type: 'google' }];
      case 'GET /access/policies': return this.policies;
      case 'GET /access/apps': return this.access;
      case 'GET /access/organizations': return { auth_domain: 'team.cloudflareaccess.com' };
      case 'GET /workers/scripts/cf-infra/settings': return { bindings: this.latest.metadata.bindings };
      case 'GET /workers/scripts/cf-infra/subdomain': return script;
      case 'POST /workers/scripts/cf-infra/subdomain': return Object.assign(script!, body);
      case 'GET /workers/scripts/cf-infra-relay/settings': return { bindings: this.relays.at(-1)!.metadata.bindings };
      case 'GET /workers/scripts/cf-infra-relay/subdomain': return script;
      case 'POST /workers/scripts/cf-infra-relay/subdomain': return Object.assign(script!, body);
      case 'PUT /workers/scripts/cf-infra-relay': return this.#upload(body, 'cf-infra-relay');
      case 'POST /workers/scripts/cf-infra/assets-upload-session': return this.#session(body.manifest);
      case 'POST /workers/assets/upload?base64=true': return this.#receive(body, token!);
      case 'PUT /workers/scripts/cf-infra': return this.#upload(body, 'cf-infra');
      default: return undefined;
    }
  }

  /** The Worker of the page. */
  get script() {
    return this.scripts.find(({ id }) => id === 'cf-infra')!;
  }

  async list(path: string): Promise<any[]> {
    return this.call('GET', path);
  }

  get latest(): Version {
    return this.versions.at(-1)!;
  }

  #session(manifest: Manifest): object {
    const jwt = `session-${this.#sessions.size}`;
    this.#sessions.set(jwt, manifest);
    const missing = Object.values(manifest).map(({ hash }) => hash).filter((hash) => !this.#uploaded.has(hash));
    // Cloudflare decides how the files are divided.
    return { jwt, buckets: [missing.slice(0, 1), missing.slice(1)].filter(({ length }) => length > 0) };
  }

  async #receive(form: FormData, token: string): Promise<object> {
    const manifest = Object.values(this.#sessions.get(token)!);
    for (const [hash, file] of form as unknown as Iterable<[string, Blob]>) {
      const content = Buffer.from(await file.text(), 'base64');
      if (manifest.find((entry) => entry.hash === hash)?.size !== content.length) throw new Error('the file is not what the manifest says');
      this.#uploaded.set(hash, { content: content.toString(), type: file.type });
    }
    return manifest.every(({ hash }) => this.#uploaded.has(hash)) ? { jwt: token } : {};
  }

  async #upload(form: FormData, id: string): Promise<object> {
    const metadata = JSON.parse(await (form.get('metadata') as Blob).text());
    const modules = new Map<string, string>();
    for (const [name, file] of form as unknown as Iterable<[string, Blob]>) if (name !== 'metadata') modules.set(name, await file.text());
    const relay = metadata.bindings.find(({ type }: { type: string }) => type === 'durable_object_namespace')?.script_name;
    if (relay !== undefined && !this.scripts.some((script) => script.id === relay)) throw new Error('the binding needs a Worker that does not exist');
    const manifest = Object.entries(this.#sessions.get(metadata.assets?.jwt) ?? {});
    if (id === 'cf-infra-relay') this.relays.push({ metadata, modules });
    else this.versions.push({ metadata, modules, files: new Map(manifest.map(([path, { hash }]) => [path, this.#uploaded.get(hash)!])) });
    // A new Worker starts with addresses of its own.
    if (!this.scripts.some((script) => script.id === id)) this.scripts.push({ id, tags: metadata.tags, enabled: true, previews_enabled: true });
    return {};
  }
}
