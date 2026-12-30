import { createHash } from 'node:crypto';

/** A file or folder, as Drive keeps it. */
interface FakeFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  appProperties: Record<string, string>;
  trashed: boolean;
  revision: string;
  modified: number;
  /** When it was made, in milliseconds. */
  created: number;
}

/** The part of the Google Drive API that the relay uses, with the files of one user. */
export class FakeDrive {
  /** Every file and folder, also those in the bin. */
  readonly files = new Map<string, FakeFile>();
  /** The content of every version, by its ID. */
  readonly revisions = new Map<string, Uint8Array>();
  /** How many bytes the Drive takes in all. */
  space = Infinity;
  /** How long a new folder is not found by a search, as when Drive lags, in milliseconds. */
  lag = 0;
  /** How long every answer takes, in milliseconds, as over the internet. */
  latency = 0;
  readonly #uploads = new Map<string, { metadata: Record<string, unknown>; size: number; parts: Uint8Array[] }>();
  #count = 0;

  /** The text of the file of this name that is not in the bin. */
  text(name: string): string | undefined {
    const file = this.#find((one) => one.name === name && !one.trashed)[0];
    return file && new TextDecoder().decode(this.revisions.get(file.revision));
  }

  /** Whether contents with this text are there, and not in the bin. */
  has(text: string): boolean {
    return this.text(createHash('sha256').update(text).digest('hex')) === text;
  }

  /** The user changes a file in Drive itself. */
  overwrite(name: string, text: string): void {
    const file = this.#find((one) => one.name === name)[0];
    file.revision = `rev-${++this.#count}`;
    this.revisions.set(file.revision, Buffer.from(text));
  }

  /** Makes everything older by this many milliseconds, as if that time had passed. */
  age(milliseconds: number): void {
    for (const file of this.files.values()) file.created -= milliseconds;
  }

  /** The folders `cf-infra` that are not in the bin, with the names of what is in each. */
  folders(): string[][] {
    return [...this.files.values()].filter((file) => file.appProperties.cfInfra === 'folder' && !file.trashed)
      .map((folder) => [...this.files.values()].filter((file) => !file.trashed && file.parents.includes(folder.id)).map(({ name }) => name).sort());
  }

  readonly handle = async (request: Request): Promise<Response> => {
    if (this.latency > 0) await new Promise((done) => setTimeout(done, this.latency));
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/drive/v3/files') return this.#list(url.searchParams);
    if (request.method === 'POST' && path === '/drive/v3/files') return this.#folder(await request.json() as Record<string, unknown>);
    if (path === '/upload/drive/v3/files' && url.searchParams.has('upload_id')) return this.#put(request, url.searchParams.get('upload_id')!);
    if (request.method === 'POST' && path === '/upload/drive/v3/files') return this.#start(request, await request.json() as Record<string, unknown>);
    const upload = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (request.method === 'PATCH' && upload && url.searchParams.get('uploadType') === 'media') return this.#replace(upload[1], new Uint8Array(await request.arrayBuffer()));
    const file = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (request.method === 'GET' && file && url.searchParams.get('alt') === 'media') return this.#download(request, file[1]);
    if (request.method === 'PATCH' && file) return this.#change(file[1], url.searchParams, await request.json() as Record<string, unknown>);
    return Response.json({ error: { code: 400, message: `not faked: ${request.method} ${path}` } }, { status: 400 });
  };

  /** Only the queries that the relay makes: properties, the type, a parent and the bin. */
  #list(query: URLSearchParams): Response {
    const q = query.get('q') ?? '';
    const properties = [...q.matchAll(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/g)];
    const type = /mimeType = '([^']+)'/.exec(q)?.[1];
    const parent = /'([^']+)' in parents/.exec(q)?.[1];
    const now = Date.now();
    const found = this.#find((file) => !file.trashed && (type === undefined || file.mimeType === type) && (parent === undefined || file.parents.includes(parent))
      && properties.every(([, key, value]) => file.appProperties[key] === value) && !(file.appProperties.cfInfra === 'folder' && now - file.created < this.lag));
    if (query.get('orderBy') === 'createdTime') found.sort((a, b) => a.created - b.created);
    const size = Number(query.get('pageSize') ?? 100);
    const start = Number(query.get('pageToken') ?? 0);
    const page = found.slice(start, start + size).map(({ id, appProperties, revision, created }) => ({ id, appProperties, createdTime: new Date(created).toISOString(), ...this.#sums(revision) }));
    return Response.json(start + size < found.length ? { files: page, nextPageToken: String(start + size) } : { files: page });
  }

  #folder(metadata: Record<string, unknown>): Response {
    const id = `folder-${++this.#count}`;
    this.files.set(id, { id, name: String(metadata.name), mimeType: String(metadata.mimeType), parents: metadata.parents as string[] ?? [], appProperties: metadata.appProperties as Record<string, string>, trashed: false, revision: '', modified: this.#count, created: Date.now() });
    return Response.json({ id });
  }

  #start(request: Request, metadata: Record<string, unknown>): Response {
    const upload = `upload-${++this.#count}`;
    this.#uploads.set(upload, { metadata, size: Number(request.headers.get('x-upload-content-length')), parts: [] });
    return new Response(null, { headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${upload}` } });
  }

  #replace(id: string, content: Uint8Array): Response {
    const file = this.files.get(id);
    if (file === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    file.revision = `rev-${++this.#count}`;
    this.revisions.set(file.revision, content);
    return Response.json({ id });
  }

  #sums(revision: string): { size?: string; sha256Checksum?: string } {
    const content = this.revisions.get(revision);
    return content === undefined ? {} : { size: String(content.length), sha256Checksum: createHash('sha256').update(content).digest('hex') };
  }

  /** The file is only there when the last part has come. */
  async #put(request: Request, id: string): Promise<Response> {
    const upload = this.#uploads.get(id);
    if (upload === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    upload.parts.push(new Uint8Array(await request.arrayBuffer()));
    const content = Buffer.concat(upload.parts);
    if (content.length < upload.size) return new Response(null, { status: 308, headers: { range: `bytes=0-${content.length - 1}` } });
    const used = [...this.files.values()].filter((file) => !file.trashed).reduce((sum, file) => sum + (this.revisions.get(file.revision)?.length ?? 0), 0);
    if (used + content.length > this.space) return Response.json({ error: { code: 403, errors: [{ reason: 'storageQuotaExceeded' }] } }, { status: 403 });
    this.#uploads.delete(id);
    const revision = `rev-${++this.#count}`;
    this.revisions.set(revision, content);
    const { name, mimeType, parents, appProperties } = upload.metadata as { name: string; mimeType: string; parents: string[]; appProperties: Record<string, string> };
    const file = `file-${++this.#count}`;
    this.files.set(file, { id: file, name, mimeType, parents, appProperties, trashed: false, revision, modified: this.#count, created: Date.now() });
    return Response.json({ id: file, ...this.#sums(revision) });
  }

  /** Also from the bin. */
  #download(request: Request, id: string): Response {
    const content = this.revisions.get(this.files.get(id)?.revision ?? '');
    if (content === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '') ?? [];
    return new Response(content.slice(Number(from), Number(to) + 1), { status: 206 });
  }

  /** Into the bin or out of it, and into another folder. */
  #change(id: string, query: URLSearchParams, change: Record<string, unknown>): Response {
    const file = this.files.get(id);
    if (file === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    // As in Drive, what is in a folder goes into the bin with it.
    if (change.trashed !== undefined) for (const one of [file, ...[...this.files.values()].filter((other) => other.parents.includes(id))]) one.trashed = change.trashed === true;
    const removed = query.get('removeParents')?.split(',') ?? [];
    file.parents = [...file.parents.filter((parent) => !removed.includes(parent)), ...query.get('addParents')?.split(',') ?? []];
    return Response.json({ id });
  }

  /** The one changed last first, as the relay asks. */
  #find(matches: (file: FakeFile) => boolean): FakeFile[] {
    return [...this.files.values()].filter(matches).sort((a, b) => b.modified - a.modified);
  }
}
