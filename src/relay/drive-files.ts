import type { DriveCall } from './drive-call.ts';
import type { DriveFile } from './drive-file.ts';
import type { DriveFolder } from './drive-folder.ts';
import type { DriveSeal } from './drive-seal.ts';
import type { DriveUpload } from './drive-upload.ts';
import type { MessageAnswer } from './message-answer.ts';

/**
 * The files of the user that the contract's `UserFiles` gives an app, kept in the user's Google Drive. Only the
 * launcher sends these, for the app that it runs. The app never sees Google's names, identifiers or answers.
 *
 * Every file is in one folder, `cf-infra` (see `#folder`), and is found by two properties of its own: the package and
 * the interface it is of, as a hash, and the name that the app gave it. Two places can create the same name at the same time, so there
 * can be two files of it: the one changed last counts.
 */
export class DriveFiles {
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly #seal: DriveSeal;
  readonly #api = 'https://www.googleapis.com';
  readonly #uploads = 'https://www.googleapis.com/upload/drive/v3/files';
  readonly #folderType = 'application/vnd.google-apps.folder';
  /** A multiple of 256 KiB, as Google wants, and small, because the relay is one Durable Object for everyone. */
  readonly part = 4 * 1024 * 1024;
  /** The contract's limit, as UTF-8. */
  readonly #sizeLimit = 10_000_000;
  /** The contract's names. */
  readonly #name = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+)?$/;
  readonly #interface = /^[A-Za-z_$][\w$]{0,99}$/;
  /** How many files a write moves into the one folder at most, so that it stays short. */
  readonly #moves = 10;
  /** How old another folder has to be before it goes into the bin: by then every search of Drive shows the older one. */
  readonly #settled = 10 * 60_000;

  constructor(fetcher: (url: string, init: RequestInit) => Promise<Response>, seal: DriveSeal) {
    this.#fetch = fetcher;
    this.#seal = seal;
  }

  /** Whether the line is one of these. */
  has(line: Record<string, unknown>): boolean {
    return ['list', 'read', 'write', 'remove'].some((name) => line[name] !== undefined);
  }

  /** `signal` ends every call to Google when the time of this message is over. */
  async answer(line: Record<string, unknown>, body: Uint8Array, user: string, token: string, signal: AbortSignal): Promise<MessageAnswer> {
    const call = (url: string, init: RequestInit = {}): Promise<Response> => this.#fetch(url, {
      ...init,
      headers: { ...init.headers as Record<string, string>, authorization: `Bearer ${token}` },
      // Google answers 308 to a part of an upload, which is no redirect.
      redirect: 'manual',
      signal,
    });
    const { list, read, write, remove } = line as Record<string, Record<string, unknown> | undefined>;
    const next = (read ?? write)?.next;
    if (typeof next === 'string') return this.#goOn(call, user, next, write !== undefined, body);
    const files = await this.#files(list ?? read ?? write ?? remove);
    if (files === undefined) return this.#say(400, 'not files of an app');
    if (list !== undefined) return this.#list(call, files);
    const name = (read ?? write ?? remove)!.name;
    if (typeof name !== 'string' || name.length > 32 || !this.#name.test(name)) return this.#say(400, 'not a name of the contract');
    const size = write?.size;
    if (write !== undefined && (!Number.isSafeInteger(size) || (size as number) < 0 || (size as number) > this.#sizeLimit)) return this.#say(400, 'not a size of the contract');
    if (write !== undefined && body.length !== Math.min(this.part, size as number)) return this.#say(400, `the first part has to have ${Math.min(this.part, size as number)} bytes`);
    const found = await this.#find(call, files, name);
    if (!Array.isArray(found)) return found;
    if (read !== undefined) return found.length === 0 ? this.#say(404, 'there is no such file') : this.#read(call, user, found[0], 0);
    if (remove !== undefined) return this.#remove(call, found);
    return this.#write(call, user, files, name, found[0]?.id, size as number, body);
  }

  async #list(call: DriveCall, files: string): Promise<MessageAnswer> {
    const names = new Set<string>();
    let page: string | undefined;
    do {
      const response = await call(this.#search(`${this.#of(files)} and trashed = false`, 'nextPageToken,files(appProperties)', page));
      if (!response.ok) return this.#failed(response);
      const { files: found = [], nextPageToken } = await response.json() as { files?: { appProperties?: Record<string, string> }[]; nextPageToken?: string };
      for (const { appProperties } of found) if (this.#name.test(appProperties?.cfInfraName ?? '')) names.add(appProperties!.cfInfraName!);
      page = nextPageToken;
    } while (page !== undefined);
    return this.#say(200, { names: [...names] });
  }

  async #read(call: DriveCall, user: string, file: DriveFile, offset: number): Promise<MessageAnswer> {
    const size = Number(file.size ?? 0);
    if (size === 0) return { status: 200, headers: [['x-size', '0']], body: new Uint8Array() };
    const end = Math.min(offset + this.part, size);
    // That version, so that a file that is changed while it is read in parts does not come back mixed.
    const response = await call(`${this.#api}/drive/v3/files/${file.id}/revisions/${file.headRevisionId}?alt=media`, { headers: { range: `bytes=${offset}-${end - 1}` } });
    if (!response.ok) return this.#failed(response);
    const content = new Uint8Array(await response.arrayBuffer());
    if (content.length !== end - offset) return this.#say(503, 'Google gave another part');
    const headers: [string, string][] = [['x-size', String(size)]];
    if (end < size) headers.push(['x-next', await this.#seal.seal({ user, read: { ...file, offset: end } })]);
    return { status: 200, headers, body: content };
  }

  async #write(call: DriveCall, user: string, files: string, name: string, id: string | undefined, size: number, body: Uint8Array): Promise<MessageAnswer> {
    const headers = { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'text/plain', 'x-upload-content-length': String(size) };
    const endpoint = id === undefined ? this.#uploads : `${this.#uploads}/${id}`;
    let started: Response;
    if (id !== undefined) {
      started = await call(`${endpoint}?uploadType=resumable`, { method: 'PATCH', headers, body: '{}' });
    } else {
      const folder = await this.#folder(call);
      if (typeof folder !== 'string') return folder;
      const metadata = { name, mimeType: 'text/plain', parents: [folder], appProperties: { cfInfraFiles: files, cfInfraName: name } };
      started = await call(`${endpoint}?uploadType=resumable`, { method: 'POST', headers, body: JSON.stringify(metadata) });
    }
    if (!started.ok) return this.#failed(started);
    const upload = started.headers.get('location') ?? '';
    if (!upload.startsWith(endpoint + '?') && !upload.startsWith(this.#uploads + '?')) return this.#say(503, 'Google gave no address for the upload');
    return this.#put(call, user, { upload, offset: 0, size }, body);
  }

  /** Google keeps the file as it was until the last part has come. */
  async #put(call: DriveCall, user: string, { upload, offset, size }: DriveUpload, body: Uint8Array): Promise<MessageAnswer> {
    const end = Math.min(offset + this.part, size);
    if (body.length !== end - offset) return this.#say(400, `this part has to have ${end - offset} bytes`);
    const range = size === 0 ? 'bytes */0' : `bytes ${offset}-${end - 1}/${size}`;
    const response = await call(upload, { method: 'PUT', headers: { 'content-range': range }, body });
    if (response.ok) return this.#say(200, {});
    if (response.status !== 308 || end === size) return this.#failed(response);
    return { status: 202, headers: [['x-next', await this.#seal.seal({ user, write: { upload, offset: end, size } })]], body: new Uint8Array() };
  }

  /** The next part, of what was sealed for this user. */
  async #goOn(call: DriveCall, user: string, next: string, writing: boolean, body: Uint8Array): Promise<MessageAnswer> {
    const opened = await this.#seal.open(next);
    if (opened === undefined || opened.user !== user) return this.#say(400, 'not a part that the relay gave this user');
    if (writing && opened.write !== undefined) return this.#put(call, user, opened.write as DriveUpload, body);
    if (!writing && opened.read !== undefined) return this.#read(call, user, opened.read as DriveFile, (opened.read as { offset: number }).offset);
    return this.#say(400, 'not a part of this');
  }

  /** Into the bin of the user's Drive, from which they can take it back. */
  async #remove(call: DriveCall, found: DriveFile[]): Promise<MessageAnswer> {
    for (const { id } of found) {
      const response = await call(`${this.#api}/drive/v3/files/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"trashed":true}' });
      if (!response.ok && response.status !== 404) return this.#failed(response);
    }
    return this.#say(200, {});
  }

  /** The files of this name, the one changed last first. Or the answer if Google refused. */
  async #find(call: DriveCall, files: string, name: string): Promise<DriveFile[] | MessageAnswer> {
    const response = await call(this.#search(`${this.#of(files)} and appProperties has { key='cfInfraName' and value='${name}' } and trashed = false`, 'files(id,size,headRevisionId)'));
    if (!response.ok) return this.#failed(response);
    return (await response.json() as { files?: DriveFile[] }).files ?? [];
  }

  /**
   * The folder that has all files, made the first time. Nothing in Drive makes looking for it and making it one step,
   * so writes that run at the same time, or a search of Drive that lags, can make several. Every write takes the
   * oldest, and brings a few files of the others into it, so that they become one again.
   */
  async #folder(call: DriveCall): Promise<string | MessageAnswer> {
    let folders = await this.#folders(call);
    if (!Array.isArray(folders)) return folders;
    if (folders.length === 0) {
      const made = await call(`${this.#api}/drive/v3/files?fields=id`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'cf-infra', mimeType: this.#folderType, appProperties: { cfInfra: 'folder' } }),
      });
      if (!made.ok) return this.#failed(made);
      const { id } = await made.json() as { id: string };
      // Another write may have made one at the same time.
      const again = await this.#folders(call);
      folders = Array.isArray(again) && again.length > 0 ? again : [{ id, createdTime: '' }];
    }
    const [folder, ...others] = folders;
    await this.#gather(call, folder.id, others);
    return folder.id;
  }

  /** Every folder of these files, the oldest first. Or the answer if Google refused. */
  async #folders(call: DriveCall): Promise<DriveFolder[] | MessageAnswer> {
    const found = await call(this.#search(`appProperties has { key='cfInfra' and value='folder' } and mimeType = '${this.#folderType}' and trashed = false`, 'files(id,createdTime)', undefined, 'createdTime'));
    if (!found.ok) return this.#failed(found);
    const folders = (await found.json() as { files?: DriveFolder[] }).files ?? [];
    // The same order for every write, also when two were made at the same time.
    return folders.sort((a, b) => a.createdTime.localeCompare(b.createdTime) || a.id.localeCompare(b.id));
  }

  /**
   * Moves a few files of the other folders into the one, and puts an empty one into the bin once it is so old that no
   * write takes it any more. When Google refuses, the write goes on, and a later one goes on with this.
   */
  async #gather(call: DriveCall, into: string, others: DriveFolder[]): Promise<void> {
    let left = this.#moves;
    for (const other of others) {
      if (left === 0) return;
      const listed = await call(this.#search(`'${other.id}' in parents and trashed = false`, 'nextPageToken,files(id)', undefined, 'createdTime', left));
      if (!listed.ok) return;
      const { files = [], nextPageToken } = await listed.json() as { files?: { id: string }[]; nextPageToken?: string };
      const some = files.slice(0, left);
      for (const { id } of some) {
        const moved = await call(`${this.#api}/drive/v3/files/${id}?${new URLSearchParams({ addParents: into, removeParents: other.id, fields: 'id' })}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
        if (!moved.ok) return;
        left--;
      }
      if (nextPageToken !== undefined || some.length < files.length) return;
      if (Date.now() - Date.parse(other.createdTime) < this.#settled) continue;
      const trashed = await call(`${this.#api}/drive/v3/files/${other.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"trashed":true}' });
      if (!trashed.ok) return;
    }
  }

  #search(q: string, fields: string, page?: string, orderBy = 'modifiedTime desc', size = 1000): string {
    const query = new URLSearchParams({ q, fields, orderBy, pageSize: String(size), spaces: 'drive' });
    if (page !== undefined) query.set('pageToken', page);
    return `${this.#api}/drive/v3/files?${query}`;
  }

  #of(files: string): string {
    return `appProperties has { key='cfInfraFiles' and value='${files}' }`;
  }

  /** A hash of the package and the interface, because Google keeps only short properties. Undefined if they are not right. */
  async #files(of: Record<string, unknown> | undefined): Promise<string | undefined> {
    const { app, files } = of ?? {};
    if (typeof app !== 'string' || app.length === 0 || app.length > 214 || typeof files !== 'string' || !this.#interface.test(files)) return undefined;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${app}\n${files}`)));
    return [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  /** What the launcher can tell the app: 401 is not allowed, 507 is full, and every other status is not available now. */
  async #failed(response: Response): Promise<MessageAnswer> {
    const reasons = response.status === 403 || response.status === 429 ? await this.#reasons(response) : [];
    if (response.status === 401 || reasons.some((reason) => ['insufficientPermissions', 'insufficientFilePermissions', 'appNotAuthorizedToFile'].includes(reason))) {
      return this.#say(401, 'Google does not allow it; connect Google Drive again on the page of the launcher');
    }
    if (reasons.includes('storageQuotaExceeded')) return this.#say(507, 'the Google Drive of the user is full');
    return this.#say(503, `Google answered ${response.status}`);
  }

  async #reasons(response: Response): Promise<string[]> {
    try {
      const { error } = await response.json() as { error?: { errors?: { reason?: string }[] } };
      return (error?.errors ?? []).map(({ reason }) => String(reason));
    } catch {
      return [];
    }
  }

  #say(status: number, value: string | object): MessageAnswer {
    return { status, headers: [['content-type', 'application/json']], body: new TextEncoder().encode(JSON.stringify(typeof value === 'string' ? { error: value } : value)) };
  }
}
