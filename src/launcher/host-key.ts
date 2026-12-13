import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import type { HomeFolder } from './home-folder.ts';

/** The key that proves to the relay that this computer is its host. Only the host has one. */
export class HostKey {
  readonly #folder: HomeFolder;
  readonly #file = 'host.json';

  constructor(folder: HomeFolder) {
    this.#folder = folder;
  }

  get exists(): boolean {
    return this.#folder.read(this.#file) !== undefined;
  }

  /** Makes a key, unless there is one. */
  create(): void {
    if (this.exists) return;
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    this.#folder.write(this.#file, JSON.stringify({ key }));
  }

  /** What the relay has to know to recognise this computer. Not a secret. */
  public(): string {
    return createPublicKey(this.#read()).export({ format: 'jwk' }).x!;
  }

  prove(nonce: string): string {
    return sign(null, Buffer.from(`cf-infra host ${nonce}`), createPrivateKey(this.#read())).toString('base64url');
  }

  #read(): string {
    return JSON.parse(this.#folder.read(this.#file)!).key;
  }
}
