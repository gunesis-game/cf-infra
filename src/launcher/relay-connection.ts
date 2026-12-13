import type { AnswerHead } from '../relay/answer-head.ts';
import type { HostQuestion } from '../relay/host-question.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { LogFile } from './log-file.ts';
import type { RelayLinks } from './relay-links.ts';
import { RelayRenewal } from './relay-renewal.ts';
import type { StateAnswer } from './state-answer.ts';
import { StateLink } from './state-link.ts';

/**
 * The one connection of this computer to the relay. The requests of all apps here go out over it, and if this computer
 * is the host, the requests from other computers come in over it. It is open while apps use it, and all the time while
 * this computer is the host.
 */
export class RelayConnection {
  readonly #links: RelayLinks;
  readonly #prove: (nonce: string) => string;
  readonly #answer: (question: HostQuestion, body: Uint8Array) => Promise<StateAnswer>;
  readonly #log: LogFile;
  readonly #frames = new RelayFrames();
  readonly #renewal = new RelayRenewal();
  readonly #sizeLimit = 1024 * 1024;
  readonly #timeLimit = 10_000;
  readonly #idleLimit = 10 * 60 * 1000;
  readonly #beat = 60_000;
  /** For all apps together. Keeps an app that asks without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  #hour = { start: -Infinity, count: 0 };
  #count = 0;
  /** The connection for new requests. */
  #link: StateLink | undefined;
  /** The connection that the relay accepted as the host. While the connection is renewed, that is the earlier one. */
  #host: StateLink | undefined;
  #opening: Promise<StateLink> | undefined;
  /** Apps do not cause an attempt before this time, after the relay could not be reached. */
  #until = -Infinity;
  #idle: NodeJS.Timeout | undefined;
  #next: NodeJS.Timeout | undefined;
  /** Runs while this computer has to be the host. */
  #heart: NodeJS.Timeout | undefined;
  #alive = true;
  /** Another computer became the host. Only a new start of the launcher tries again, so that the two do not take turns. */
  #replaced = false;

  /** Takes what signs the proof that this is the host, and what answers a request that comes in. */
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

  /** Sends a request of an app here. Never throws an error. The contract says that the status is 503 if the data cannot be reached. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    try {
      const id = ++this.#count;
      const frame = this.#frames.encode({ ...question, id }, body);
      if (frame.length > this.#sizeLimit) return this.#refuse(413, 'This is too large.');
      if (!this.#allowed()) {
        this.#log.line(`${question.app} gets no data, because the apps asked more than ${this.#hourLimit} times in an hour`);
        return this.#refuse(503, 'The apps use their data too often. Try again later.');
      }
      const link = await this.#open(false);
      this.#wait();
      const answer = await link.ask(id, frame, this.#timeLimit);
      if (answer !== undefined && answer.status !== 503) return answer;
      this.#log.line(`${question.app} cannot reach its data: ${answer === undefined ? 'no answer came' : 'the host is not there now'}`);
    } catch (error) {
      this.#log.line(`${question.app} cannot reach its data: ${(error as Error).message}`);
    }
    return this.#refuse(503, 'The data cannot be reached now.');
  }

  /** Stays connected as the host, until `release()`. Does nothing if it does that already. */
  hold(): void {
    if (this.#heart !== undefined || this.#replaced) return;
    clearTimeout(this.#idle);
    this.#heart = setInterval(() => this.#check(), this.#beat);
    if (this.#link?.usable(this.#renewal)) this.#claim(this.#link);
    else void this.#stay();
  }

  /** This computer is not the host any more. The next request of an app opens a new connection. */
  release(): void {
    if (this.#heart === undefined) return;
    this.#rest();
    this.close();
  }

  close(): void {
    clearTimeout(this.#idle);
    const links = [this.#link, this.#host];
    this.#link = this.#host = undefined;
    for (const link of links) link?.close();
  }

  /** Returns a connection that can be used. Takes whether to try even if the relay could not be reached a moment ago. */
  async #open(now: boolean): Promise<StateLink> {
    const user = await this.#links.user();
    if (user === undefined) throw new Error('nobody is signed in');
    if (this.#link?.user === user && this.#link.usable(this.#renewal)) return this.#link;
    if (!now && this.#opening === undefined && Date.now() < this.#until) throw new Error('the relay could not be reached a moment ago');
    // Once for all that need it.
    this.#opening ??= this.#connect(user).finally(() => this.#opening = undefined);
    const link = await this.#opening;
    // The relay takes the user from the connection.
    if (link.user !== user) throw new Error('another user signed in');
    return link;
  }

  async #connect(user: string): Promise<StateLink> {
    let link: StateLink | undefined;
    try {
      const opened = await this.#links.open((message) => this.#receive(message, link!), () => this.#closed(link));
      if (!opened.open) throw new Error('the relay ended the connection');
      link = new StateLink(user, opened);
    } catch (error) {
      const pause = this.#renewal.pause();
      this.#until = Date.now() + pause;
      this.#retry(pause);
      throw error;
    }
    const before = this.#link;
    this.#link = link;
    // The host goes on over the earlier one until the relay accepts the new one.
    if (before !== this.#host) before?.end();
    if (this.#heart === undefined) this.#wait();
    else this.#claim(link);
    return link;
  }

  /** Opens a connection if there is none, because the host needs one all the time. */
  async #stay(): Promise<void> {
    try {
      await this.#open(true);
    } catch (error) {
      this.#log.line(`the host is not connected: ${(error as Error).message}`);
      // Also if it never came to an attempt, for example because nobody is signed in.
      this.#retry();
    }
  }

  /** Does nothing if this computer is not the host, or if the next attempt is planned already. */
  #retry(pause?: number): void {
    if (this.#heart === undefined || this.#next !== undefined) return;
    this.#next = setTimeout(() => {
      this.#next = undefined;
      void this.#stay();
    }, pause ?? this.#renewal.pause());
  }

  /** Asks the relay to make this computer the host. It answers with a text to sign. */
  #claim(link: StateLink): void {
    this.#alive = true;
    link.send(JSON.stringify({ host: true }));
  }

  #receive(message: unknown, link: StateLink): void {
    link.hear();
    if (link === this.#link) this.#alive = true;
    if (message === 'pong') return this.#renewal.reset();
    if (typeof message === 'string') return this.#told(JSON.parse(message), link);
    const frame = this.#frames.decode(message);
    if (frame === undefined) return;
    this.#renewal.reset();
    if (frame.head.from !== undefined) return void this.#pass(frame.head as unknown as HostQuestion, frame.body);
    const { id, status, headers } = frame.head as unknown as AnswerHead;
    link.settle(id, { status, headers, body: frame.body });
  }

  /** What the relay says about who is the host. */
  #told({ prove, host }: { prove?: unknown; host?: unknown }, link: StateLink): void {
    if (typeof prove === 'string') return link.send(JSON.stringify({ proof: this.#prove(prove) }));
    // An earlier connection is not the host any more when the new one is.
    if (link !== this.#link || this.#heart === undefined) return;
    this.#renewal.reset();
    const before = this.#host;
    if (host === true) {
      if (before === undefined) this.#log.line('the host is connected');
      this.#host = link;
      if (before !== link) before?.end();
      return;
    }
    this.#host = undefined;
    if (before !== link) {
      before?.end();
      // It stays connected. The relay ends all connections when it gets another key.
      return this.#log.line('the relay does not recognise this computer as the host');
    }
    this.#log.line('another computer became the host');
    this.#replaced = true;
    this.#rest();
    this.#wait();
  }

  #closed(link: StateLink | undefined): void {
    if (link === undefined) return;
    if (link === this.#host) this.#host = undefined;
    if (link === this.#link) {
      this.#link = undefined;
      if (this.#heart !== undefined) this.#log.line('the connection of the host ended');
      this.#retry();
    }
    link.close();
  }

  /** Without any message since the last `ping`, the connection is dead. */
  #check(): void {
    const link = this.#link;
    if (link === undefined) return;
    if (!this.#alive || !link.open) {
      this.#log.line('the connection of the host does not answer');
      this.close();
      return void this.#stay();
    }
    this.#alive = false;
    link.send('ping');
    if (!link.usable(this.#renewal) && this.#next === undefined) void this.#stay();
  }

  #rest(): void {
    clearInterval(this.#heart);
    clearTimeout(this.#next);
    this.#heart = this.#next = undefined;
  }

  async #pass(question: HostQuestion, body: Uint8Array): Promise<void> {
    let answer: StateAnswer;
    try {
      answer = await this.#answer(question, body);
    } catch (error) {
      this.#log.line(`a request from the relay got no answer: ${(error as Error).message}`);
      answer = { status: 503, headers: [], body: new Uint8Array() };
    }
    const { status, headers, body: content } = answer;
    // The connection can be a new one by now. The relay finds the user in any case.
    if (this.#host?.open) this.#host.send(this.#frames.encode({ to: question.from, id: question.id, status, headers }, content));
  }

  /** Closes the connection when no app has used it for a while, unless this computer is the host. */
  #wait(): void {
    clearTimeout(this.#idle);
    if (this.#heart !== undefined) return;
    this.#idle = setTimeout(() => this.close(), this.#idleLimit);
    this.#idle.unref();
  }

  #allowed(): boolean {
    if (Date.now() - this.#hour.start >= 60 * 60 * 1000) this.#hour = { start: Date.now(), count: 0 };
    return ++this.#hour.count <= this.#hourLimit;
  }

  #refuse(status: number, text: string): StateAnswer {
    return { status, headers: [['content-type', 'text/plain']], body: new TextEncoder().encode(text) };
  }
}
