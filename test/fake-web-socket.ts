import type { FakeRelay } from './fake-relay.ts';
import type { FakeSocket } from './fake-socket.ts';

/** The other end of a connection to the relay, as Cloudflare gives it to a Worker. */
export class FakeWebSocket extends EventTarget {
  /** Cloudflare's default, with which a message would not be an `ArrayBuffer`. */
  binaryType = 'blob';
  readonly #relay: FakeRelay;
  readonly #socket: FakeSocket;

  constructor(relay: FakeRelay, socket: FakeSocket) {
    super();
    this.#relay = relay;
    this.#socket = socket;
  }

  accept(): void {
    if (this.binaryType !== 'arraybuffer') throw new Error('this would give a Blob');
    this.#socket.connect(
      (message) => queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: (message as Uint8Array).slice().buffer }))),
      (code) => queueMicrotask(() => this.dispatchEvent(Object.assign(new Event('close'), { code }))),
    );
  }

  send(message: Uint8Array): void {
    queueMicrotask(() => void this.#relay.receive(this.#socket, message.slice().buffer as ArrayBuffer));
  }

  close(): void {
    if (this.#socket.readyState === 1) this.#relay.closed(this.#socket);
  }
}
