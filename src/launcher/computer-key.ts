import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import type { HomeFolder } from './home-folder.ts';

/** Tells this computer apart from all others, and proves it. Every computer makes its own key when it is first needed. */
export class ComputerKey {
  readonly #home: HomeFolder;
  readonly #file = 'computer.json';

  constructor(home: HomeFolder) {
    this.#home = home;
  }

  /** What others know this computer by. Not a secret. */
  public(): string {
    return createPublicKey(this.#private()).export({ format: 'jwk' }).x!;
  }

  prove(nonce: string): string {
    return sign(null, Buffer.from(`cf-infra host ${nonce}`), createPrivateKey(this.#private())).toString('base64url');
  }

  #private(): string {
    const kept = this.#home.read(this.#file);
    if (kept !== undefined) return JSON.parse(kept).key;
    const key = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    this.#home.write(this.#file, JSON.stringify({ key }));
    return key;
  }
}
