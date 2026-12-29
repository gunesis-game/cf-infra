import { randomBytes } from 'node:crypto';
import type { FileOffer } from './file-offer.ts';
import { ShareFailure } from './share-failure.ts';

/** The files that the apps on this computer offer now, each by the text that stands for it. */
export class FileOffers {
  /** Stands for this launcher until it stops, so that it knows its own offers from those of another one. */
  readonly #place = randomBytes(16).toString('hex');
  readonly #text = /^([0-9a-f]{32})\.[\w-]{43}$/;
  readonly #offers = new Map<string, FileOffer>();

  /** Returns the text, which nobody can guess. The offer is forgotten when it ends. */
  add(offer: FileOffer): string {
    const text = `${this.#place}.${randomBytes(32).toString('base64url')}`;
    this.#offers.set(text, offer);
    offer.ended.addEventListener('abort', () => this.#offers.delete(text), { once: true });
    return text;
  }

  /** Two computers cannot connect yet (docs/file-share.md), so the offer of another launcher is not available. */
  get(text: string): FileOffer {
    const offer = this.#offers.get(text);
    if (offer !== undefined) return offer;
    const place = this.#text.exec(text)?.[1];
    if (place === undefined || place === this.#place) throw new ShareFailure('gone', 'nobody offers this file now');
    throw new ShareFailure('unavailable', 'the file is offered on another computer, or was before the launcher started again');
  }
}
