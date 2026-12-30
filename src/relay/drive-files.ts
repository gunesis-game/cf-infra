import type { DriveCall } from './drive-call.ts';
import type { DriveContents } from './drive-contents.ts';
import type { DriveFolder } from './drive-folder.ts';
import { DriveRefusal } from './drive-refusal.ts';
import type { StoredContents } from './stored-contents.ts';

/**
 * Contents of files in the Google Drive of one user, each under its address: its SHA-256. That is the name of the file
 * at Google too, so that users see that it is not theirs to change. Which file has which contents is only in the
 * manifest, and in the backup of it that is next to them (docs/drive.md).
 */
export class DriveFiles {
  readonly #api = 'https://www.googleapis.com/drive/v3/files';
  readonly #uploads = 'https://www.googleapis.com/upload/drive/v3/files';
  readonly #folderType = 'application/vnd.google-apps.folder';
  /** Small, because the relay is one Durable Object for everyone. */
  readonly part = 4 * 1024 * 1024;
  /** Google takes parts of a multiple of this, except the last. */
  readonly #step = 256 * 1024;
  /** How many files one message moves or puts into the bin at most, so that it stays short. */
  readonly #moves = 10;
  /** How old another folder has to be before it goes into the bin: by then every search of Drive shows the older one. */
  readonly #settled = 10 * 60_000;
  /** How old contents have to be that no file has. Newer ones can be of a file that is being saved. */
  readonly #unused = 60 * 60_000;

  /** Whether Google lets us use the Drive now. */
  async check(call: DriveCall): Promise<void> {
    await this.#folders(call);
  }

  /** Returns the identifier of these contents, or undefined if they are not there. */
  async find(call: DriveCall, address: string): Promise<string | undefined> {
    const { files } = await this.#list(call, `${this.#has('cfInfraAddress', address)} and trashed = false`, 'files(id,sha256Checksum)');
    // The user can have changed one.
    return (files as DriveContents[]).find(({ sha256Checksum: sum }) => sum === undefined || sum === address)?.id;
  }

  /** Starts an upload. Returns the address at Google that the parts go to. */
  async start(call: DriveCall, address: string, size: number): Promise<string> {
    const metadata = { name: address, mimeType: 'application/octet-stream', parents: [await this.#folder(call)], appProperties: { cfInfra: 'contents', cfInfraAddress: address } };
    const started = await call(`${this.#uploads}?uploadType=resumable&fields=id,sha256Checksum`, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(size) },
      body: JSON.stringify(metadata),
    });
    if (!started.ok) throw await this.#failed(started);
    const upload = started.headers.get('location') ?? '';
    if (!upload.startsWith(`${this.#uploads}?`)) throw new DriveRefusal(503, 'Google gave no address for the upload');
    return upload;
  }

  /** Returns what is stored when that was the last part, and else undefined. Google has no file before that. */
  async put(call: DriveCall, upload: string, address: string, size: number, offset: number, body: Uint8Array): Promise<StoredContents | undefined> {
    const end = offset + body.length;
    if (end > size || (end < size && (body.length === 0 || body.length % this.#step !== 0))) throw new DriveRefusal(400, `a part has a multiple of ${this.#step} bytes, except the last`);
    const range = size === 0 ? 'bytes */0' : `bytes ${offset}-${end - 1}/${size}`;
    const response = await call(upload, { method: 'PUT', headers: { 'content-range': range }, body: body as Uint8Array<ArrayBuffer> });
    if (response.status === 308 && end < size) return undefined;
    if (!response.ok) throw await this.#failed(response);
    const { id, sha256Checksum: sum } = await response.json() as DriveContents;
    if (sum === undefined || sum === address) return { address, size, id };
    await this.#trash(call, id);
    throw new DriveRefusal(400, 'the contents do not have this address');
  }

  /** The launcher that gets them checks that they are what they should be. */
  async read(call: DriveCall, id: string, offset: number, length: number): Promise<Uint8Array> {
    const response = await call(`${this.#api}/${id}?alt=media`, { headers: { range: `bytes=${offset}-${offset + length - 1}` } });
    if (!response.ok) throw await this.#failed(response);
    const content = new Uint8Array(await response.arrayBuffer());
    if (content.length !== length) throw new DriveRefusal(503, 'Google gave another part');
    return content;
  }

  /**
   * Puts contents that no file has any more into the bin, from which the user can take them back. `used` gives the
   * addresses that files have now, and is asked again before and after each, because files change meanwhile.
   * Returns what is there, by address, and whether there is more to do.
   */
  async tidy(call: DriveCall, used: () => Set<string>): Promise<{ there: Map<string, string>; more: boolean }> {
    const there = new Map<string, string>();
    const unused: DriveContents[] = [];
    let page: string | undefined;
    do {
      const { files, nextPageToken } = await this.#list(call, `${this.#has('cfInfra', 'contents')} and trashed = false`, 'nextPageToken,files(id,createdTime,sha256Checksum,appProperties)', page);
      const now = used();
      for (const file of files as DriveContents[]) {
        const address = file.appProperties?.cfInfraAddress ?? '';
        const changed = file.sha256Checksum !== undefined && file.sha256Checksum !== address;
        // Two places can have saved the same at the same time, and then one is enough.
        if (!changed && !there.has(address) && (now.has(address) || Date.now() - Date.parse(file.createdTime) < this.#unused)) there.set(address, file.id);
        else unused.push(file);
      }
      page = nextPageToken;
    } while (page !== undefined);
    for (const { id, appProperties, sha256Checksum } of unused.slice(0, this.#moves)) {
      const address = appProperties?.cfInfraAddress ?? '';
      const needed = (): boolean => !there.has(address) && used().has(address);
      if (sha256Checksum === address && needed()) continue;
      await this.#trash(call, id);
      if (sha256Checksum === address && needed()) await this.#trash(call, id, false);
    }
    return { there, more: unused.length > this.#moves };
  }

  /** Replaces the backup of the manifest if it is another one. */
  async backUp(call: DriveCall, text: string): Promise<void> {
    const content = new TextEncoder().encode(text);
    const { files } = await this.#list(call, `${this.#has('cfInfra', 'manifest')} and trashed = false`, 'files(id,sha256Checksum)');
    let [file] = files as DriveContents[];
    if (file === undefined) {
      file = await this.#create(call, { name: 'manifest', mimeType: 'application/json', parents: [await this.#folder(call)], appProperties: { cfInfra: 'manifest' } }) as DriveContents;
    } else {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', content));
      if (file.sha256Checksum === [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('')) return;
    }
    const written = await call(`${this.#uploads}/${file.id}?uploadType=media`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: content });
    if (!written.ok) throw await this.#failed(written);
  }

  /**
   * The folder that has all files, made the first time. Nothing in Drive makes looking for it and making it one step,
   * so writes that run at the same time, or a search of Drive that lags, can make several. Every write takes the
   * oldest, and brings a few files of the others into it, so that they become one again.
   */
  async #folder(call: DriveCall): Promise<string> {
    let folders = await this.#folders(call);
    if (folders.length === 0) {
      const { id } = await this.#create(call, { name: 'cf-infra', mimeType: this.#folderType, appProperties: { cfInfra: 'folder' } });
      // Another write may have made one at the same time.
      folders = await this.#folders(call);
      if (folders.length === 0) folders = [{ id, createdTime: '' }];
    }
    const [folder, ...others] = folders;
    await this.#gather(call, folder.id, others);
    return folder.id;
  }

  async #create(call: DriveCall, metadata: object): Promise<{ id: string }> {
    const made = await call(`${this.#api}?fields=id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(metadata) });
    if (!made.ok) throw await this.#failed(made);
    return await made.json() as { id: string };
  }

  /** Every folder of these files, the oldest first. */
  async #folders(call: DriveCall): Promise<DriveFolder[]> {
    const { files } = await this.#list(call, `${this.#has('cfInfra', 'folder')} and mimeType = '${this.#folderType}' and trashed = false`, 'files(id,createdTime)');
    // The same order for every write, also when two were made at the same time.
    return (files as DriveFolder[]).sort((a, b) => a.createdTime.localeCompare(b.createdTime) || a.id.localeCompare(b.id));
  }

  /**
   * Moves a few files of the other folders into the one, and puts an empty one into the bin once it is so old that no
   * write takes it any more. When Google refuses, the write goes on, and a later one goes on with this.
   */
  async #gather(call: DriveCall, into: string, others: DriveFolder[]): Promise<void> {
    let left = this.#moves;
    try {
      for (const other of others) {
        if (left === 0) return;
        const { files, nextPageToken } = await this.#list(call, `'${other.id}' in parents and trashed = false`, 'nextPageToken,files(id)', undefined, left);
        const some = files.slice(0, left);
        for (const { id } of some) {
          const moved = await call(`${this.#api}/${id}?${new URLSearchParams({ addParents: into, removeParents: other.id, fields: 'id' })}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' });
          if (!moved.ok) return;
          left--;
        }
        if (nextPageToken !== undefined || some.length < files.length) return;
        if (Date.now() - Date.parse(other.createdTime) >= this.#settled) await this.#trash(call, other.id);
      }
    } catch (error) {
      if (!(error instanceof DriveRefusal)) throw error;
    }
  }

  /** Into the bin of the user's Drive, or out of it. */
  async #trash(call: DriveCall, id: string, trashed = true): Promise<void> {
    const response = await call(`${this.#api}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed }) });
    if (!response.ok && response.status !== 404) throw await this.#failed(response);
  }

  async #list(call: DriveCall, q: string, fields: string, page?: string, size = 1000): Promise<{ files: { id: string }[]; nextPageToken?: string }> {
    const query = new URLSearchParams({ q, fields, orderBy: 'createdTime', pageSize: String(size), spaces: 'drive' });
    if (page !== undefined) query.set('pageToken', page);
    const response = await call(`${this.#api}?${query}`);
    if (!response.ok) throw await this.#failed(response);
    return { files: [], ...await response.json() as object };
  }

  #has(key: string, value: string): string {
    return `appProperties has { key='${key}' and value='${value}' }`;
  }

  /** What the launcher can tell the app: 401 is not allowed, 507 is full, and every other status is not available now. */
  async #failed(response: Response): Promise<DriveRefusal> {
    const reasons = response.status === 403 || response.status === 429 ? await this.#reasons(response) : [];
    if (response.status === 401 || reasons.some((reason) => ['insufficientPermissions', 'insufficientFilePermissions', 'appNotAuthorizedToFile'].includes(reason))) {
      return new DriveRefusal(401, 'Google does not allow it; connect Google Drive again on the page of the launcher');
    }
    if (reasons.includes('storageQuotaExceeded')) return new DriveRefusal(507, 'the Google Drive of the user is full');
    return new DriveRefusal(503, `Google answered ${response.status}`);
  }

  async #reasons(response: Response): Promise<string[]> {
    try {
      const { error } = await response.json() as { error?: { errors?: { reason?: string }[] } };
      return (error?.errors ?? []).map(({ reason }) => String(reason));
    } catch {
      return [];
    }
  }
}
