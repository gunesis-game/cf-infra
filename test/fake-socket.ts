import type { RelaySocket } from '../src/relay/relay-socket.ts';

/** The relay's end of a connection, as Cloudflare gives it. Keeps what is sent until something takes it. */
export class FakeSocket implements RelaySocket {
  readyState = 1;
  /** Why the relay closed it. */
  code: number | undefined;
  readonly sent: (string | Uint8Array<ArrayBuffer>)[] = [];
  #deliver: ((message: string | Uint8Array<ArrayBuffer>) => void) | undefined;
  #closed: ((code: number) => void) | undefined;
  #attachment = '';

  send(message: string | Uint8Array<ArrayBuffer>): void {
    if (this.readyState !== 1) throw new TypeError('the WebSocket is closed');
    if (this.#deliver) this.#deliver(message);
    else this.sent.push(message);
  }

  close(code = 1000): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.code = code;
    this.#closed?.(code);
  }

  /** As text, because Cloudflare keeps a copy. */
  serializeAttachment(value: unknown): void {
    this.#attachment = JSON.stringify(value);
    if (this.#attachment.length > 16384) throw new Error('the attachment is too large');
  }

  deserializeAttachment(): unknown {
    return JSON.parse(this.#attachment);
  }

  connect(deliver: (message: string | Uint8Array<ArrayBuffer>) => void, closed: (code: number) => void): void {
    this.#deliver = deliver;
    this.#closed = closed;
    for (const message of this.sent.splice(0)) deliver(message);
  }
}
