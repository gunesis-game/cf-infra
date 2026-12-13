import { RelayFrames } from '../relay/relay-frames.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { LogFile } from './log-file.ts';
import type { RelayLinks } from './relay-links.ts';
import type { StateAnswer } from './state-answer.ts';
import { StateLink } from './state-link.ts';

/** Sends the requests of all apps for their data to the relay, over one connection that is only open while apps use it. */
export class StateClient {
  readonly #links: RelayLinks;
  readonly #log: LogFile;
  readonly #frames = new RelayFrames();
  readonly #sizeLimit = 1024 * 1024;
  readonly #timeLimit = 10_000;
  /** The relay closes a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  readonly #idleLimit = 10 * 60 * 1000;
  /** For all apps together. Keeps an app that asks without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  /** How long nothing is tried after the relay could not be reached. Doubles each time, because every attempt can cost a request. */
  readonly #pauses = { first: 5000, longest: 5 * 60 * 1000 };
  #pause = this.#pauses.first;
  #link: StateLink | undefined;
  #opening: Promise<StateLink> | undefined;
  #idle: NodeJS.Timeout | undefined;
  #until = -Infinity;
  #hour = { start: -Infinity, count: 0 };
  #count = 0;

  constructor(links: RelayLinks, log: LogFile) {
    this.#links = links;
    this.#log = log;
  }

  /** Never throws an error. The contract says that the status is 503 if the data cannot be reached. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    try {
      const id = ++this.#count;
      const frame = this.#frames.encode({ ...question, id }, body);
      if (frame.length > this.#sizeLimit) return this.#refuse(413, 'This is too large.');
      if (!this.#allowed()) {
        this.#log.line(`${question.app} gets no data, because the apps asked more than ${this.#hourLimit} times in an hour`);
        return this.#refuse(503, 'The apps use their data too often. Try again later.');
      }
      const link = await this.#open();
      this.#wait();
      const answer = await link.ask(id, frame, this.#timeLimit);
      if (answer !== undefined && answer.status !== 503) return answer;
      this.#log.line(`${question.app} cannot reach its data: ${answer === undefined ? 'no answer came' : 'the host is not there now'}`);
    } catch (error) {
      this.#log.line(`${question.app} cannot reach its data: ${(error as Error).message}`);
    }
    return this.#refuse(503, 'The data cannot be reached now.');
  }

  close(): void {
    clearTimeout(this.#idle);
    this.#link?.end();
    this.#link = undefined;
  }

  async #open(): Promise<StateLink> {
    const user = await this.#links.user();
    if (user === undefined) throw new Error('nobody is signed in');
    if (this.#link?.user === user && this.#link.usable(this.#ageLimit)) return this.#link;
    // Once for all requests that need it.
    this.#opening ??= this.#connect(user).finally(() => this.#opening = undefined);
    const link = await this.#opening;
    // The relay takes the user from the connection.
    if (link.user !== user) throw new Error('another user signed in');
    return link;
  }

  async #connect(user: string): Promise<StateLink> {
    if (Date.now() < this.#until) throw new Error('the relay could not be reached a moment ago');
    this.close();
    const link = new StateLink(user);
    try {
      link.use(await this.#links.open('/relay', (message) => link.receive(message), () => link.drop()));
    } catch (error) {
      this.#until = Date.now() + this.#pause;
      this.#pause = Math.min(this.#pause * 2, this.#pauses.longest);
      throw error;
    }
    this.#pause = this.#pauses.first;
    return this.#link = link;
  }

  /** Closes the connection when no app has used it for a while. */
  #wait(): void {
    clearTimeout(this.#idle);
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
