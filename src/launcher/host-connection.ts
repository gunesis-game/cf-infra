import { closeCodes } from '../relay/close-codes.ts';
import type { HostQuestion } from '../relay/host-question.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { LogFile } from './log-file.ts';
import type { RelayLink } from './relay-link.ts';
import type { RelayLinks } from './relay-links.ts';
import type { StateAnswer } from './state-answer.ts';

/** Keeps this computer connected to the relay as the host, and passes on the requests that come from there. */
export class HostConnection {
  status: 'connecting' | 'connected' | 'not recognised' | 'replaced' = 'connecting';
  readonly #links: RelayLinks;
  readonly #prove: (nonce: string) => string;
  readonly #answer: (question: HostQuestion, body: Uint8Array) => Promise<StateAnswer>;
  readonly #log: LogFile;
  readonly #frames = new RelayFrames();
  readonly #beat = 60_000;
  readonly #ageLimit = 50 * 60 * 1000;
  readonly #longestPause = 5 * 60 * 1000;
  /** The connection that is the host now. */
  #link: RelayLink | undefined;
  /** Changes with every attempt to connect, so that what belongs to an earlier one is recognised. */
  #attempt = 0;
  #pause = 1000;
  #next: NodeJS.Timeout | undefined;
  #heart: NodeJS.Timeout | undefined;
  #alive = true;

  /** Takes what signs the proof that this is the host, and what answers a request. */
  constructor(
    links: RelayLinks,
    prove: (nonce: string) => string,
    answer: (question: HostQuestion, body: Uint8Array) => Promise<StateAnswer>,
    log: LogFile,
  ) {
    this.#links = links;
    this.#prove = prove;
    this.#answer = answer;
    this.#log = log;
  }

  /** Does nothing if it is connected already. */
  start(): void {
    // After `replaced`, another computer is the host. Only a new start of the launcher tries again.
    if (this.#heart !== undefined || this.status === 'replaced') return;
    this.#heart = setInterval(() => this.#check(), this.#beat);
    this.#connect();
  }

  stop(): void {
    if (this.#heart === undefined) return;
    this.#attempt++;
    clearInterval(this.#heart);
    clearTimeout(this.#next);
    this.#heart = undefined;
    this.#link?.close();
    this.#link = undefined;
    this.status = 'connecting';
  }

  /** Opens a new connection. An earlier one stays the host until the new one is. */
  #connect(): void {
    const attempt = ++this.#attempt;
    clearTimeout(this.#next);
    this.#links.open(
      '/relay/host',
      (message, link) => this.#receive(message, link, attempt),
      (code, link) => this.#closed(code, link, attempt),
    ).then((link) => {
      if (attempt !== this.#attempt) link.close();
    }, (error: Error) => {
      if (attempt !== this.#attempt) return;
      this.#log.line(`the host is not connected: ${error.message}`);
      this.#retry();
    });
  }

  #receive(message: unknown, link: RelayLink, attempt: number): void {
    if (typeof message !== 'string') return void this.#pass(message);
    if (message === 'pong') {
      if (link === this.#link) this.#alive = true;
      return;
    }
    if (attempt !== this.#attempt) return;
    const { prove, host } = JSON.parse(message);
    if (typeof prove === 'string') link.send(JSON.stringify({ proof: this.#prove(prove) }));
    if (host !== true) return;
    if (this.#link !== link) this.#link?.close();
    this.#link = link;
    this.#alive = true;
    this.#pause = 1000;
    if (this.status !== 'connected') this.#log.line('the host is connected');
    this.status = 'connected';
  }

  #closed(code: number, link: RelayLink, attempt: number): void {
    if (link === this.#link) this.#link = undefined;
    // An earlier connection ends when the new one takes over.
    if (attempt !== this.#attempt) return;
    this.#log.line(`the connection of the host ended (${code})`);
    if (code === closeCodes.replaced) {
      this.stop();
      this.status = 'replaced';
      return;
    }
    if (this.#link === undefined) this.status = code === closeCodes.notHost ? 'not recognised' : 'connecting';
    if (code === closeCodes.notHost) this.#pause = this.#longestPause;
    this.#retry();
  }

  #retry(): void {
    this.#next = setTimeout(() => this.#connect(), this.#pause);
    this.#pause = Math.min(this.#pause * 2, this.#longestPause);
  }

  /** Without an answer to `ping`, the connection is dead. */
  #check(): void {
    const link = this.#link;
    if (link === undefined) return;
    if (!this.#alive) {
      this.#log.line('the connection of the host does not answer');
      link.close();
      this.#link = undefined;
      this.status = 'connecting';
      return this.#connect();
    }
    this.#alive = false;
    link.send('ping');
    if (Date.now() - link.since > this.#ageLimit) this.#connect();
  }

  async #pass(message: unknown): Promise<void> {
    const frame = this.#frames.decode(message);
    if (frame === undefined) return;
    const question = frame.head as unknown as HostQuestion;
    let answer: StateAnswer;
    try {
      answer = await this.#answer(question, frame.body);
    } catch (error) {
      this.#log.line(`a request from the relay got no answer: ${(error as Error).message}`);
      answer = { status: 503, headers: [], body: new Uint8Array() };
    }
    const { status, headers, body } = answer;
    // The connection can be a new one by now. The relay finds the user in any case.
    if (this.#link?.open) this.#link.send(this.#frames.encode({ to: question.from, id: question.id, status, headers }, body));
  }
}
