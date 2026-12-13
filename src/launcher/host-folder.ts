import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { StateFolders } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-folders.ts';
import { HomeFolder } from './home-folder.ts';

/**
 * The folder with the data of all apps, on the one computer that has the store, and the key that proves that this is
 * that computer. It is next to the folder of the launcher and not in it, so that removing the launcher keeps the data.
 */
export class HostFolder {
  readonly path: string;
  readonly #file = 'host.json';

  constructor(path: string) {
    this.path = path;
  }

  /** Whether this computer is the one with the store. */
  get exists(): boolean {
    return existsSync(join(this.path, this.#file));
  }

  /** Makes this computer the one with the store. Keeps the key and the folders if it is already. */
  create(backup?: string): void {
    if (this.exists) return;
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    new HomeFolder(this.path).write(this.#file, JSON.stringify({ key, ...(backup === undefined ? {} : { backup: resolve(backup) }) }));
  }

  /** The same every time, as the contract asks. */
  folders(): StateFolders {
    const { backup = join(this.path, 'backup') } = this.#read();
    const folders = { data: join(this.path, 'data'), backup };
    for (const folder of Object.values(folders)) mkdirSync(folder, { recursive: true, mode: 0o700 });
    return folders;
  }

  /** What the relay has to know to recognise this computer. Not a secret. */
  publicKey(): string {
    return createPublicKey(this.#read().key).export({ format: 'jwk' }).x!;
  }

  prove(nonce: string): string {
    return sign(null, Buffer.from(`cf-infra host ${nonce}`), createPrivateKey(this.#read().key)).toString('base64url');
  }

  #read(): { key: string; backup?: string } {
    return JSON.parse(readFileSync(join(this.path, this.#file), 'utf8'));
  }
}
