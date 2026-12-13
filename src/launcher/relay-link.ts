/** One connection to the relay. */
export class RelayLink {
  readonly since = Date.now();
  /** Resolves when the connection can be used, and rejects if that never happens. */
  readonly opened: Promise<void>;
  readonly #socket: WebSocket;
  #ended = false;

  /** Calls `closed` once if the connection ends after it was open, in any other way than with `close()`. */
  constructor(address: string, token: string, receive: (message: unknown, link: RelayLink) => void, closed: (code: number, link: RelayLink) => void) {
    // Only the WebSocket of Node.js takes headers.
    const socket = new WebSocket(address, { headers: { authorization: `Bearer ${token}` } } as unknown as string[]);
    this.#socket = socket;
    socket.binaryType = 'arraybuffer';
    this.opened = new Promise((resolve, reject) => {
      let open = false;
      const end = (code: number): void => {
        clearTimeout(late);
        if (this.#ended) return;
        this.#ended = true;
        if (open) closed(code, this);
        else reject(new Error('the relay cannot be reached'));
      };
      const late = setTimeout(() => {
        reject(new Error('the relay does not answer'));
        this.close();
      }, 10_000);
      socket.addEventListener('open', () => {
        clearTimeout(late);
        open = true;
        resolve();
      });
      socket.addEventListener('message', ({ data }) => this.#ended || receive(data, this));
      socket.addEventListener('close', ({ code }) => end(code));
      socket.addEventListener('error', () => end(1006));
    });
  }

  get open(): boolean {
    return !this.#ended && this.#socket.readyState === WebSocket.OPEN;
  }

  send(message: string | Uint8Array<ArrayBuffer>): void {
    this.#socket.send(message);
  }

  /** Ends the connection at once, also if the other side does not answer any more. */
  close(): void {
    this.#ended = true;
    this.#socket.close();
  }
}
