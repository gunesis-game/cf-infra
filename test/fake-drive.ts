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
}

/** The part of the Google Drive API that the relay uses, with the files of one user. */
export class FakeDrive {
  /** Every file and folder, also those in the bin. */
  readonly files = new Map<string, FakeFile>();
  /** The content of every version, by its ID. */
  readonly revisions = new Map<string, Uint8Array>();
  /** How many bytes the Drive takes in all. */
  space = Infinity;
  readonly #uploads = new Map<string, { id?: string; metadata?: Record<string, unknown>; size: number; parts: Uint8Array[] }>();
  #count = 0;

  /** The text of the file of this name that counts, as the relay finds it. */
  text(name: string): string | undefined {
    const file = this.#find((one) => one.name === name && !one.trashed)[0];
    return file && new TextDecoder().decode(this.revisions.get(file.revision));
  }

  readonly handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && path === '/drive/v3/files') return this.#list(url.searchParams);
    if (request.method === 'POST' && path === '/drive/v3/files') return this.#folder(await request.json() as Record<string, unknown>);
    if (path === '/upload/drive/v3/files' && url.searchParams.has('upload_id')) return this.#put(request, url.searchParams.get('upload_id')!);
    if (request.method === 'POST' && path === '/upload/drive/v3/files') return this.#start(request, undefined, await request.json() as Record<string, unknown>);
    const upload = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (request.method === 'PATCH' && upload) return this.#start(request, upload[1]);
    const revision = /^\/drive\/v3\/files\/([^/]+)\/revisions\/([^/]+)$/.exec(path);
    if (request.method === 'GET' && revision && url.searchParams.get('alt') === 'media') return this.#download(request, revision[1], revision[2]);
    const file = /^\/drive\/v3\/files\/([^/]+)$/.exec(path);
    if (request.method === 'PATCH' && file) return this.#trash(file[1], await request.json() as Record<string, unknown>);
    return Response.json({ error: { code: 400, message: `not faked: ${request.method} ${path}` } }, { status: 400 });
  };

  /** Only the queries that the relay makes: properties, the type and the bin. */
  #list(query: URLSearchParams): Response {
    const q = query.get('q') ?? '';
    const properties = [...q.matchAll(/appProperties has \{ key='([^']+)' and value='([^']+)' \}/g)];
    const type = /mimeType = '([^']+)'/.exec(q)?.[1];
    const found = this.#find((file) => !file.trashed && (type === undefined || file.mimeType === type) && properties.every(([, key, value]) => file.appProperties[key] === value));
    const size = Number(query.get('pageSize') ?? 100);
    const start = Number(query.get('pageToken') ?? 0);
    const page = found.slice(start, start + size).map(({ id, appProperties, revision }) => ({ id, appProperties, headRevisionId: revision, size: String(this.revisions.get(revision)?.length ?? 0) }));
    return Response.json(start + size < found.length ? { files: page, nextPageToken: String(start + size) } : { files: page });
  }

  #folder(metadata: Record<string, unknown>): Response {
    const id = `folder-${++this.#count}`;
    this.files.set(id, { id, name: String(metadata.name), mimeType: String(metadata.mimeType), parents: [], appProperties: metadata.appProperties as Record<string, string>, trashed: false, revision: '', modified: this.#count });
    return Response.json({ id });
  }

  #start(request: Request, id: string | undefined, metadata?: Record<string, unknown>): Response {
    if (id !== undefined && !this.files.has(id)) return Response.json({ error: { code: 404 } }, { status: 404 });
    const upload = `upload-${++this.#count}`;
    this.#uploads.set(upload, { id, metadata, size: Number(request.headers.get('x-upload-content-length')), parts: [] });
    return new Response(null, { headers: { location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${upload}` } });
  }

  /** The file only changes when the last part has come. */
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
    if (upload.id !== undefined) {
      Object.assign(this.files.get(upload.id)!, { revision, modified: this.#count });
      return Response.json({ id: upload.id });
    }
    const { name, mimeType, parents, appProperties } = upload.metadata as { name: string; mimeType: string; parents: string[]; appProperties: Record<string, string> };
    const file = `file-${++this.#count}`;
    this.files.set(file, { id: file, name, mimeType, parents, appProperties, trashed: false, revision, modified: this.#count });
    return Response.json({ id: file });
  }

  #download(request: Request, id: string, revision: string): Response {
    const content = this.files.get(id)?.trashed === false ? this.revisions.get(revision) : undefined;
    if (content === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '') ?? [];
    return new Response(content.slice(Number(from), Number(to) + 1), { status: 206 });
  }

  #trash(id: string, change: Record<string, unknown>): Response {
    const file = this.files.get(id);
    if (file === undefined) return Response.json({ error: { code: 404 } }, { status: 404 });
    file.trashed = change.trashed === true;
    return Response.json({ id });
  }

  /** The one changed last first, as the relay asks. */
  #find(matches: (file: FakeFile) => boolean): FakeFile[] {
    return [...this.files.values()].filter(matches).sort((a, b) => b.modified - a.modified);
  }
}
