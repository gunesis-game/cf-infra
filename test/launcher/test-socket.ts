import { RelayFrames } from '../../src/relay/relay-frames.ts';

const frames = new RelayFrames();

/** A WebSocket that only exists in a test, so that hours can pass at once. The test says what the relay does. */
export class TestSocket extends EventTarget {
  readonly sent: (string | Uint8Array<ArrayBuffer>)[] = [];
  open = true;

  send(message: string | Uint8Array<ArrayBuffer>): void {
    if (this.open) this.sent.push(message);
  }

  close(): void {
    this.open = false;
  }

  /** The relay or the network ends the connection. */
  end(): void {
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }

  /** The relay sends a text. */
  say(data: string): void {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  /** The relay sends a request or an answer. */
  pass(head: object): void {
    this.dispatchEvent(new MessageEvent('message', { data: frames.encode(head).buffer }));
  }

  /** What was sent since the last call, without the bodies. */
  take(): unknown[] {
    return this.sent.splice(0).map((message) => typeof message === 'string' ? message : frames.decode(message.buffer)!.head);
  }
}
