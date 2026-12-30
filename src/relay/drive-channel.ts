import type { DriveConnection } from './drive-connection.ts';
import type { DriveFiles } from './drive-files.ts';
import { DriveRefusal } from './drive-refusal.ts';
import type { DriveSeal } from './drive-seal.ts';
import type { DriveTokens } from './drive-tokens.ts';
import type { ManifestEntry } from './manifest-entry.ts';
import type { ManifestKey } from './manifest-key.ts';
import type { Manifest } from './manifest.ts';
import type { MessageAnswer } from './message-answer.ts';
import type { StoredContents } from './stored-contents.ts';

type Line = Record<string, unknown>;

/**
 * The channel `drive`, which the relay answers itself, as the user of the connection. The one exception to the rule
 * that the relay never looks at the state, decided by the owner on 2026-12-17. Only the launcher sends to it: to
 * connect Google Drive, and for the files that it gives apps (docs/drive.md).
 * The state is one JSON line, a newline, and the bytes of a part of a file, if there are any.
 * The address of contents is no permission: a launcher asks for a file of the manifest, and gets the contents of that.
 */
export class DriveChannel {
  readonly name = 'drive';
  readonly #tokens: DriveTokens;
  readonly #files: DriveFiles;
  readonly #seal: DriveSeal;
  readonly #manifest: Manifest;
  /** The launcher waits 10 seconds for every answer. */
  readonly #timeLimit = 8000;
  readonly #receiptLimit = 60 * 60_000;
  /** What two launchers need to connect, in characters. */
  readonly #sdpLimit = 20_000;
  /** Google takes 124 bytes for a property, but a path is only in the manifest. This keeps its rows small. */
  readonly #pathLimit = 2000;
  /** One part of a path, as the contract says. */
  readonly #name = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+)?$/;
  readonly #interface = /^[A-Za-z_$][\w$]{0,99}$/;
  readonly #address = /^[0-9a-f]{64}$/;

  constructor(tokens: DriveTokens, files: DriveFiles, seal: DriveSeal, manifest: Manifest) {
    this.#tokens = tokens;
    this.#files = files;
    this.#seal = seal;
    this.#manifest = manifest;
  }

  /**
   * Takes the connection that sent the message with this `id`, and what gives the others whose launchers follow the
   * manifest. Returns undefined if one of those answers instead.
   */
  async answer(own: DriveConnection, others: () => DriveConnection[], id: number, state: Uint8Array): Promise<MessageAnswer | undefined> {
    const end = state.indexOf(10);
    const line = this.#json(state.subarray(0, end === -1 ? state.length : end));
    const body = end === -1 ? new Uint8Array() : state.subarray(end + 1);
    const signal = AbortSignal.timeout(this.#timeLimit);
    try {
      if (line === undefined) throw new DriveRefusal(400, 'the first line is not a JSON object');
      if (body.length > this.#files.part) throw new DriveRefusal(413, 'a part has at most 4 MiB');
      const [[use, value] = ['', undefined]] = Object.entries(line);
      const values = Object(value) as Line;
      switch (use) {
        case 'start': return this.#say(200, { address: this.#tokens.start(own.identity, this.#text(values.state, 16, 200)) });
        case 'connect': return this.#sealed(await this.#tokens.connect(own, this.#text(values.code, 1, 2000), signal));
        case 'check': return await this.#check(own, signal);
        case 'changes': return this.#changes(own, values);
        case 'put': return await this.#put(own, values, body, signal);
        case 'save': return await this.#save(own, others, values);
        case 'remove': return this.#change(own, others, this.#key(own, values), undefined, values.base);
        case 'read': return await this.#read(own, others, values, signal);
        case 'who': return this.#who(own, others, id, values);
        case 'offer': return this.#offer(own, others, id, values);
        case 'tidy': return await this.#tidy(own, signal);
      }
      throw new DriveRefusal(400, 'not something that the channel drive does');
    } catch (error) {
      if (error instanceof DriveRefusal) return this.#say(error.status, { error: error.message });
      if ((error as Error).name === 'TimeoutError') return this.#say(504, { error: 'Google did not answer in time' });
      console.error(`drive: ${(error as Error).message}`);
      return this.#say(502, { error: 'Google or the manifest cannot be reached now' });
    }
  }

  async #check(own: DriveConnection, signal: AbortSignal): Promise<MessageAnswer> {
    await this.#files.check(await this.#tokens.call(own, signal));
    return this.#say(200, {});
  }

  #changes(own: DriveConnection, { manifest, after, whole }: Line): MessageAnswer {
    if (!Number.isSafeInteger(after) || (after as number) < 0) throw new DriveRefusal(400, 'changes needs the number of the last one');
    own.follow();
    return this.#say(200, this.#manifest.changes(manifest, after as number, whole === true));
  }

  /** Brings contents into the Google Drive of the user. They are of no file before `save`, which needs the receipt. */
  async #put(own: DriveConnection, { next, address, size }: Line, body: Uint8Array, signal: AbortSignal): Promise<MessageAnswer> {
    const { user } = own.identity;
    let upload: { address: string; size: number; upload: string; offset: number };
    let call;
    if (next !== undefined) {
      upload = await this.#opened(user, next, 'put') as typeof upload;
      call = await this.#tokens.call(own, signal);
    } else {
      if (typeof address !== 'string' || !this.#address.test(address) || !Number.isSafeInteger(size) || (size as number) < 0) throw new DriveRefusal(400, 'put needs an address and a size');
      call = await this.#tokens.call(own, signal);
      // Only what this user has already is not sent again. Otherwise somebody could get contents by naming their address.
      const there = await this.#files.find(call, address);
      if (there !== undefined) return this.#receipt(user, { address, size: size as number, id: there });
      upload = { address, size: size as number, upload: await this.#files.start(call, address, size as number), offset: 0 };
    }
    const stored = await this.#files.put(call, upload.upload, upload.address, upload.size, upload.offset, body);
    if (stored !== undefined) return this.#receipt(user, stored);
    return this.#next(202, await this.#seal.seal({ user, put: { ...upload, offset: upload.offset + body.length } }));
  }

  async #receipt(user: string, stored: StoredContents): Promise<MessageAnswer> {
    this.#manifest.keep(user, stored);
    return this.#say(200, { receipt: await this.#seal.seal({ user, receipt: { ...stored, until: Date.now() + this.#receiptLimit } }) });
  }

  async #save(own: DriveConnection, others: () => DriveConnection[], values: Line): Promise<MessageAnswer> {
    const key = this.#key(own, values);
    const { until, ...stored } = await this.#opened(own.identity.user, values.receipt, 'receipt') as unknown as StoredContents & { until: number };
    if (until < Date.now()) throw new DriveRefusal(400, 'this receipt is too old');
    return this.#change(own, others, key, stored, values.base);
  }

  /** Every launcher hears of it before the one that asked. */
  #change(own: DriveConnection, others: () => DriveConnection[], key: ManifestKey, stored: StoredContents | undefined, base: unknown): MessageAnswer {
    // The contract does nothing when a private file is not there.
    if (stored === undefined && key.user !== '' && this.#manifest.entry(key) === undefined) return this.#say(200, {});
    if (base !== undefined && typeof base !== 'string') throw new DriveRefusal(400, 'not a revision');
    const entry = this.#manifest.change(key, stored, own.identity, base);
    if (entry === 409) throw new DriveRefusal(409, 'somebody else changed the file');
    if (entry === 507) throw new DriveRefusal(507, 'the manifest is full');
    if (entry === 503) throw new DriveRefusal(503, 'no more changes today');
    for (const connection of [own, ...others()]) connection.send({ changed: { manifest: this.#manifest.id, entry } });
    return this.#say(200, { revision: this.#manifest.revision(entry) });
  }

  /** From the Google Drive of the keeper, for which one of their launchers has to be connected. */
  async #read(own: DriveConnection, others: () => DriveConnection[], values: Line, signal: AbortSignal): Promise<MessageAnswer> {
    const { user } = own.identity;
    let from: { keeper: string; id: string; size: number; offset: number };
    if (values.next !== undefined) {
      from = await this.#opened(user, values.next, 'read') as typeof from;
    } else {
      const { key, entry } = this.#asked(own, values);
      from = { keeper: entry.keeper, id: this.#manifest.stored(key), size: entry.size, offset: 0 };
    }
    const wanted = Number.isSafeInteger(values.length) ? Math.min(Math.max(values.length as number, 1), this.#files.part) : this.#files.part;
    const length = Math.min(wanted, from.size - from.offset);
    if (length === 0) return { status: 200, headers: [], body: new Uint8Array() };
    const mine = from.keeper === user;
    // Any launcher of the keeper that has their Drive.
    const keeper = [own, ...others()].find(({ identity, access }) => identity.user === from.keeper && access !== undefined);
    if (keeper === undefined) throw mine ? new DriveRefusal(401, 'Google Drive is not connected') : new DriveRefusal(503, 'who keeps this file is not connected');
    let content: Uint8Array;
    try {
      content = await this.#files.read(await this.#tokens.call(keeper, signal), from.id, from.offset, length);
    } catch (error) {
      // That the keeper no longer allows it says nothing about this user.
      if (error instanceof DriveRefusal && !mine) throw new DriveRefusal(503, 'who keeps this file does not have it now');
      throw error;
    }
    const offset = from.offset + length;
    if (offset === from.size) return { status: 200, headers: [], body: content };
    return this.#next(200, await this.#seal.seal({ user, read: { ...from, offset } }), content);
  }

  /** Asks the others who has the contents of a file. The first that has them answers with its `place`. */
  #who(own: DriveConnection, others: () => DriveConnection[], id: number, values: Line): undefined {
    const { entry } = this.#asked(own, values);
    const not = Array.isArray(values.not) ? values.not : [];
    const asked = this.#allowed(others, entry).filter((other) => !not.includes(other.id));
    own.send({ id, subscribers: asked.filter((other) => this.#pass(own, other, id, { who: entry.address, place: other.id })).length });
  }

  /** Passes on what the launcher at `place` needs to connect. The file then goes straight from one to the other. */
  #offer(own: DriveConnection, others: () => DriveConnection[], id: number, values: Line): undefined {
    const { entry } = this.#asked(own, values);
    const sdp = this.#text(values.sdp, 1, this.#sdpLimit);
    const other = this.#allowed(others, entry).find((one) => one.id === values.place);
    own.send({ id, subscribers: other !== undefined && this.#pass(own, other, id, { offer: entry.address, sdp }) ? 1 : 0 });
  }

  /** Without the identity, because the other side does not need to know who asks. */
  #pass(own: DriveConnection, other: DriveConnection, id: number, state: object): boolean {
    return other.send({ id, channel: this.name, from: own.id, text: true }, new TextEncoder().encode(JSON.stringify(state)));
  }

  /** The contents of a private file only come from its user. */
  #allowed(others: () => DriveConnection[], { user }: ManifestEntry): DriveConnection[] {
    return others().filter(({ identity }) => user === '' || identity.user === user);
  }

  /** Puts what is not needed any more into the bin, and writes the backup. Says which contents Google does not have, so that the launcher can bring them again. */
  async #tidy(own: DriveConnection, signal: AbortSignal): Promise<MessageAnswer> {
    const { user } = own.identity;
    const call = await this.#tokens.call(own, signal);
    const used = (): Set<string> => new Set(this.#manifest.kept(user).map(({ address }) => address));
    const { there, more } = await this.#files.tidy(call, used);
    const kept = this.#manifest.kept(user);
    const missing = new Map<string, number>();
    for (const { address, size } of kept) {
      const id = there.get(address);
      if (id === undefined) missing.set(address, size);
      else this.#manifest.keep(user, { address, size, id });
    }
    const files = kept.map(({ user: owner, scope, files: name, path, address, size, change, at }) => ({ shared: owner === '', scope, files: name, path, address, size, change, at }));
    await this.#files.backUp(call, JSON.stringify({ manifest: this.#manifest.id, files }));
    return this.#say(200, { missing: [...missing].slice(0, 100).map(([address, size]) => ({ address, size })), more });
  }

  /** The file that a launcher wants the contents of. It says which ones, because the file can have changed. */
  #asked(own: DriveConnection, values: Line): { key: ManifestKey; entry: ManifestEntry } {
    const key = this.#key(own, values);
    const entry = this.#manifest.entry(key);
    if (entry === undefined || entry.address !== values.address) throw new DriveRefusal(409, 'the file has other contents now');
    return { key, entry };
  }

  /** The user of a private file is the one of the connection, whatever the message says. */
  #key({ identity }: DriveConnection, { shared, scope, files, path }: Line): ManifestKey {
    if (typeof shared !== 'boolean' || typeof files !== 'string' || !this.#interface.test(files)) throw new DriveRefusal(400, 'not files of an app');
    if (typeof path !== 'string' || path.split('/').some((part) => part.length > 32 || !this.#name.test(part))) throw new DriveRefusal(400, 'not a path of the contract');
    if (path.length > this.#pathLimit) throw new DriveRefusal(507, 'the path is too long');
    return { user: shared ? '' : identity.user, scope: this.#text(scope, 1, 300), files, path };
  }

  /** What the relay sealed for this user before. */
  async #opened(user: string, sealed: unknown, kind: string): Promise<Line> {
    const opened = typeof sealed === 'string' ? await this.#seal.open(sealed) : undefined;
    if (opened?.user !== user || opened[kind] === undefined) throw new DriveRefusal(400, `not a ${kind} that the relay gave this user`);
    return opened[kind] as Line;
  }

  #text(value: unknown, least: number, most: number): string {
    if (typeof value !== 'string' || value.length < least || value.length > most) throw new DriveRefusal(400, 'a text that is needed is not there, or has a wrong length');
    return value;
  }

  #json(bytes: Uint8Array): Line | undefined {
    try {
      const value = JSON.parse(new TextDecoder().decode(bytes));
      return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  #sealed(sealed: string): MessageAnswer {
    return { status: 200, headers: [['content-type', 'text/plain; charset=utf-8']], body: new TextEncoder().encode(sealed) };
  }

  #next(status: number, next: string, body: Uint8Array = new Uint8Array()): MessageAnswer {
    return { status, headers: [['x-next', next]], body };
  }

  #say(status: number, value: object): MessageAnswer {
    return { status, headers: [['content-type', 'application/json']], body: new TextEncoder().encode(JSON.stringify(value)) };
  }
}
