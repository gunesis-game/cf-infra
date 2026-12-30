import { setTimeout as wait } from 'node:timers/promises';

/** The connection of WebRTC to the other launcher, with one channel for a file. Messages come in the order that they were sent. */
export class PeerLink {
  readonly #connection: any;
  /** How many milliseconds to wait for the next message. A copy that goes on has no limit. */
  readonly #silence = 30_000;
  /** The same for the connection. Some networks allow none, and then the file comes from Google Drive. */
  readonly #connecting = 8000;
  /** How long to look for the addresses of this computer. */
  readonly #gathering = 3000;
  readonly #messages: (string | Buffer)[] = [];
  readonly #closed = Promise.withResolvers<void>();
  #channel: any;
  #failure: Error | undefined;
  /** Something came, the channel opened, or it all ended. */
  #changed: (() => void) | undefined;

  /** Takes a new connection of the library `node-datachannel`. */
  constructor(connection: any) {
    this.#connection = connection;
    connection.onStateChange((state: string) => {
      if (state === 'failed' || state === 'closed') this.#end();
    });
  }

  /** Returns what the other side needs to connect. Takes what that side sent, if it was first. */
  async describe(remote?: string): Promise<string> {
    const gathered = new Promise<void>((resolve) => this.#connection.onGatheringStateChange((state: string) => state === 'complete' && resolve()));
    if (remote === undefined) {
      this.#use(this.#connection.createDataChannel('file'));
    } else {
      this.#connection.onDataChannel((channel: any) => this.#use(channel));
      this.#connection.setRemoteDescription(remote, 'offer');
    }
    await Promise.race([gathered, wait(this.#gathering)]);
    return this.#connection.localDescription().sdp;
  }

  answered(sdp: string): void {
    this.#connection.setRemoteDescription(sdp, 'answer');
  }

  /** Resolves when the other side can be reached. */
  async open(): Promise<void> {
    await this.#until(() => this.#channel?.isOpen() === true);
  }

  send(message: object | Buffer): void {
    if (this.#channel?.isOpen() !== true) throw new Error('the connection ended');
    if (message instanceof Buffer) this.#channel.sendMessageBinary(message);
    else this.#channel.sendMessage(JSON.stringify(message));
  }

  /** Returns the next message: bytes of the file, or anything else as an object. */
  async read(): Promise<Buffer | Record<string, unknown>> {
    await this.#until(() => this.#messages.length > 0);
    const message = this.#messages.shift()!;
    return typeof message === 'string' ? Object(JSON.parse(message)) : message;
  }

  /** Makes everything that waits here fail. */
  fail(error: Error): void {
    this.#failure ??= error;
    this.#changed?.();
  }

  /** Throws the error that `fail` got. */
  check(): void {
    if (this.#failure !== undefined) throw this.#failure;
  }

  /** Waits a moment for the other side to close, because what was sent last can still be on its way. */
  async close(moment: number): Promise<void> {
    if (this.#channel?.isOpen() === true) await Promise.race([this.#closed.promise, wait(moment)]);
    this.#connection.close();
    // That tells the other side too, which it would else only find out after a while.
    await wait(200);
  }

  #use(channel: any): void {
    this.#channel = channel;
    channel.onOpen(() => this.#changed?.());
    channel.onClosed(() => this.#end());
    channel.onMessage((message: string | Buffer) => {
      this.#messages.push(message);
      this.#changed?.();
    });
    this.#changed?.();
  }

  #end(): void {
    this.#closed.resolve();
    this.fail(new Error('the connection ended'));
  }

  /** What came before the connection ended can still be read. */
  async #until(ready: () => boolean): Promise<void> {
    while (!ready()) {
      this.check();
      const late = setTimeout(() => this.fail(new Error('the other launcher does not react')), this.#channel?.isOpen() === true ? this.#silence : this.#connecting);
      await new Promise<void>((resolve) => this.#changed = resolve);
      clearTimeout(late);
    }
  }
}
