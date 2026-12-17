/**
 * Encrypts what the relay hands out of Google Drive, with a key that only the relay has: the renewal token of Google,
 * and where a file that is read or written in parts goes on. Only the relay can open it, and nobody can change it.
 */
export class DriveSeal {
  readonly #secret: string;
  #key: Promise<CryptoKey> | undefined;

  /** Takes the key as base64: 32 bytes. */
  constructor(secret: string) {
    this.#secret = secret;
  }

  async seal(value: object): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await this.#cryptoKey(), new TextEncoder().encode(JSON.stringify(value))));
    const all = new Uint8Array(iv.length + sealed.length);
    all.set(iv);
    all.set(sealed, iv.length);
    return btoa(String.fromCharCode(...all)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }

  /** Undefined if the relay did not seal it, or it was changed. */
  async open(sealed: string): Promise<Record<string, unknown> | undefined> {
    const all = this.#bytes(sealed);
    if (all.length < 13) return undefined;
    try {
      const opened = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12) }, await this.#cryptoKey(), all.subarray(12))));
      return typeof opened === 'object' && opened !== null ? opened : undefined;
    } catch {
      return undefined;
    }
  }

  #cryptoKey(): Promise<CryptoKey> {
    this.#key ??= crypto.subtle.importKey('raw', this.#bytes(this.#secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
    return this.#key;
  }

  /** Takes base64 and base64url. Empty if it is neither. */
  #bytes(text: string): Uint8Array<ArrayBuffer> {
    try {
      return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
    } catch {
      return new Uint8Array();
    }
  }
}
