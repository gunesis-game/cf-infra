import { randomBytes } from 'node:crypto';
import type { FileOffer } from './file-offer.ts';
import { ShareFailure } from './share-failure.ts';

/** The files that the apps on this computer offer now, each by the text that stands for it. */
export class FileOffers {
  /** Stands for this launcher until it stops, and is the name of its channel for files. */
  readonly place = randomBytes(16).toString('hex');
  readonly #text = /^([0-9a-f]{32})\.[\w-]{43}$/;
  readonly #offers = new Map<string, FileOffer>();
  readonly #offered: () => void;

  /** Takes what to call after each new offer. */
  constructor(offered: () => void) {
    this.#offered = offered;
  }

  get size(): number {
    return this.#offers.size;
  }

  /** Returns the text, which nobody can guess. The offer is forgotten when it ends. */
  add(offer: FileOffer): string {
    const text = `${this.place}.${randomBytes(32).toString('base64url')}`;
    this.#offers.set(text, offer);
    offer.ended.addEventListener('abort', () => this.#offers.delete(text), { once: true });
    this.#offered();
    return text;
  }

  /** Returns undefined for a text of another launcher. */
  get(text: string): FileOffer | undefined {
    const offer = this.#offers.get(text);
    const place = this.#text.exec(text)?.[1];
    if (offer === undefined && (place === undefined || place === this.place)) throw new ShareFailure('gone', 'nobody offers this file now');
    return offer;
  }
}
