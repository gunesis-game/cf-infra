import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { HomeFolder } from './home-folder.ts';

/**
 * The folder with the data of all apps, on the one computer that has the store, and the key that proves that this is
 * that computer. It is next to the folder of the launcher and not in it, so that removing the launcher keeps the data.
 */
export class HostFolder {
  readonly path: string;
  readonly #launcher: string;
  readonly #file = 'host.json';

  /** Takes the folder of the launcher. */
  constructor({ path }: HomeFolder) {
    this.path = `${path}-data`;
    this.#launcher = path;
  }

  /** Whether this computer is the one with the store. */
  get exists(): boolean {
    return existsSync(join(this.path, this.#file));
  }

  /** Makes this computer the one with the store. Keeps the key if it is already. */
  create(): void {
    if (this.exists) return;
    this.#write({ key: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string });
  }

  /** Sets where the folder for one need of the store is, written as `name=path`. Moves nothing. */
  place(choice: string): void {
    const [, name, path] = /^([^=]+)=(.+)$/s.exec(choice) ?? [];
    if (name === undefined) throw new Error(`"${choice}" does not say which folder goes where. Write it as name=path, with the name that the store uses.`);
    // A shell does not replace this after the name.
    const folder = resolve(path.replace(/^~(?=[\\/]|$)/, () => homedir()));
    // The store could otherwise read the key, or change the launcher.
    const taken = [this.path, this.#launcher].some((own) => this.#contains(own, folder) || this.#contains(folder, own));
    if (taken) throw new Error(`${folder} cannot be used, because the launcher has files of its own there.`);
    this.#write({ ...this.#read(), folders: { ...this.placed(), [name]: folder } });
  }

  /** The folders that the owner put somewhere else, by the name of the need. */
  placed(): Record<string, string> {
    return this.#read().folders ?? {};
  }

  /** The folders for these needs of the store. The same one for a name every time, as the contract asks. */
  folders(names: readonly string[]): Record<string, string> {
    const placed = this.placed();
    return Object.fromEntries(names.map((name) => {
      const folder = Object.hasOwn(placed, name) ? placed[name] : join(this.path, this.#directory(name));
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      return [name, folder];
    }));
  }

  /** What the relay has to know to recognise this computer. Not a secret. */
  publicKey(): string {
    return createPublicKey(this.#read().key).export({ format: 'jwk' }).x!;
  }

  prove(nonce: string): string {
    return sign(null, Buffer.from(`cf-infra host ${nonce}`), createPrivateKey(this.#read().key)).toString('base64url');
  }

  /** Some systems see no difference between `data` and `Data`, and Windows reserves names such as `con`. */
  #directory(name: string): string {
    if (/^[a-z][a-z0-9_]*$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/.test(name)) return name;
    return `folder-${createHash('sha256').update(name).digest('hex').slice(0, 16)}`;
  }

  #contains(parent: string, path: string): boolean {
    const way = relative(parent, path);
    return !isAbsolute(way) && way.split(/[\\/]/)[0] !== '..';
  }

  #read(): { key: string; folders?: Record<string, string> } {
    return JSON.parse(readFileSync(join(this.path, this.#file), 'utf8'));
  }

  #write(settings: { key: string; folders?: Record<string, string> }): void {
    new HomeFolder(this.path).write(this.#file, JSON.stringify(settings));
  }
}
