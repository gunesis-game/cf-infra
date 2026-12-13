import type { LogFile } from '../../src/launcher/log-file.ts';
import type { RelayLink } from '../../src/launcher/relay-link.ts';
import type { RelayLinks } from '../../src/launcher/relay-links.ts';

type Receive = (message: unknown, link: RelayLink) => void;
type Closed = (code: number, link: RelayLink) => void;

/** One connection that only exists in a test. */
export class TestLink {
  readonly since = Date.now();
  readonly sent: (string | Uint8Array<ArrayBuffer>)[] = [];
  readonly path: string;
  readonly #receive: Receive;
  readonly #closed: Closed;
  open = true;

  constructor(path: string, receive: Receive, closed: Closed) {
    this.path = path;
    this.#receive = receive;
    this.#closed = closed;
  }

  send(message: string | Uint8Array<ArrayBuffer>): void {
    this.sent.push(message);
  }

  close(): void {
    this.open = false;
  }

  /** The relay sends something. */
  receive(message: string | Uint8Array<ArrayBuffer>): void {
    this.#receive(typeof message === 'string' ? message : message.slice().buffer, this as unknown as RelayLink);
  }

  /** The relay or the network ends the connection. */
  end(code: number): void {
    if (!this.open) return;
    this.open = false;
    this.#closed(code, this as unknown as RelayLink);
  }
}

/** Opens connections that only exist in a test, so that hours can pass at once. */
export class TestLinks {
  readonly opened: TestLink[] = [];
  readonly lines: string[] = [];
  readonly log = { line: (text: string) => void this.lines.push(text) } as unknown as LogFile;
  name: string | undefined = 'u1';
  broken = false;
  attempts = 0;

  get last(): TestLink {
    return this.opened.at(-1)!;
  }

  async user(): Promise<string | undefined> {
    return this.name;
  }

  async open(path: string, receive: Receive, closed: Closed): Promise<RelayLink> {
    this.attempts++;
    if (this.broken) throw new Error('the relay cannot be reached');
    this.opened.push(new TestLink(path, receive, closed));
    return this.last as unknown as RelayLink;
  }

  get real(): RelayLinks {
    return this as unknown as RelayLinks;
  }

  /** Lets everything happen that does not wait for a timer. */
  async settle(): Promise<void> {
    for (let count = 0; count < 50; count++) await Promise.resolve();
  }
}
