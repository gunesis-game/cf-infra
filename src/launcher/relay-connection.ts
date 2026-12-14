import type { ReceivedQuestion } from '../relay/received-question.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { ComputerKey } from './computer-key.ts';
import type { LogFile } from './log-file.ts';
import type { QuestionAnswerer } from './question-answerer.ts';
import { RelayWebSocket } from './relay-web-socket.ts';
import type { SignIn } from './sign-in.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * The connection of this computer to the relay, the same on every computer. It has one WebSocket, opens it when it is
 * needed, and replaces it when it is not good any more.
 */
export class RelayConnection {
  readonly #create: (token: string) => WebSocket;
  readonly #signIn: SignIn;
  readonly #key: ComputerKey;
  readonly #log: LogFile;
  /** For the body of a question or an answer. A little less than the relay accepts, because the headers come on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  /** For all apps together. Keeps an app that asks without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  readonly #idleLimit = 10 * 60 * 1000;
  readonly #pauses = { first: 1000, longest: 5 * 60 * 1000 };
  #hour = { start: -Infinity, count: 0 };
  #asked = -Infinity;
  #answerer: QuestionAnswerer | undefined;
  #socket: RelayWebSocket | undefined;
  #opening: Promise<RelayWebSocket> | undefined;
  /** No attempt to connect comes before `next`. Every attempt can cost a request, so the pause doubles if they come soon after each other. */
  #attempt = { next: -Infinity, pause: 0 };

  /** Takes what opens a WebSocket to the relay with a token of the user. */
  constructor(create: (token: string) => WebSocket, signIn: SignIn, key: ComputerKey, log: LogFile) {
    this.#create = create;
    this.#signIn = signIn;
    this.#key = key;
    this.#log = log;
    setInterval(() => this.#check(), 60_000).unref();
  }

  /** Sends a question of an app here. Never throws an error. The contract says that the status is 503 if the data cannot be reached. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    if (body.length > this.#sizeLimit) return this.#refuse(413, 'This is too large.');
    this.#asked = Date.now();
    try {
      this.#count();
      const answer = await (await this.#open()).ask(question, body);
      if (answer.status !== 503) return answer;
      this.#log.line(`${question.app} cannot reach its data: nobody answers now`);
    } catch (error) {
      this.#log.line(`${question.app} cannot reach its data: ${(error as Error).message}`);
    }
    return this.#refuse(503, 'The data cannot be reached now.');
  }

  /** Takes what answers the questions that come in, or undefined if nothing here does. */
  answerWith(answerer: QuestionAnswerer | undefined): void {
    this.#answerer = answerer;
    void this.#check();
  }

  /** Before the launcher ends. The relay may not notice otherwise, and then others wait for an answer. */
  close(): void {
    this.#socket?.close();
  }

  /** Stays connected while something here answers questions, because one can come at any moment. Otherwise only while apps ask. */
  async #check(): Promise<void> {
    if (this.#answerer === undefined) {
      if (Date.now() - this.#asked >= this.#idleLimit) this.#socket?.finish();
      return;
    }
    try {
      (await this.#open()).ping();
    } catch (error) {
      this.#log.line(`not connected to the relay: ${(error as Error).message}`);
    }
  }

  async #open(): Promise<RelayWebSocket> {
    const user = (await this.#signIn.identity())?.user;
    if (user === undefined) throw new Error('nobody is signed in');
    if (this.#socket?.usable && this.#socket.user === user) return this.#socket;
    // Once for all that need it.
    const socket = await (this.#opening ??= this.#replace(user).finally(() => this.#opening = undefined));
    if (socket.user !== user) throw new Error('another user signed in');
    return socket;
  }

  /** The earlier WebSocket is there until the new one is ready, and then finishes what it has. */
  async #replace(user: string): Promise<RelayWebSocket> {
    const { next, pause } = this.#attempt;
    const { first, longest } = this.#pauses;
    const now = Date.now();
    if (now < next) throw new Error('the last attempt to connect was a moment ago');
    const following = now - next > longest ? first : Math.min(pause * 2, longest);
    this.#attempt = { next: now + following, pause: following };
    const socket = new RelayWebSocket(this.#create(await this.#signIn.token()), user, this.#key, (question, body) => this.#answer(question, body));
    await socket.ready;
    this.#log.line('connected to the relay');
    this.#socket?.finish();
    this.#socket = socket;
    void socket.closed.then(() => this.#check());
    return socket;
  }

  async #answer(question: ReceivedQuestion, body: Uint8Array): Promise<StateAnswer> {
    try {
      if (this.#answerer === undefined) throw new Error('no app on this computer takes it');
      return await this.#answerer.answer(question, body, this.#sizeLimit);
    } catch (error) {
      this.#log.line(`a question from the relay got no answer: ${(error as Error).message}`);
      return this.#refuse(503, 'The data cannot be reached now.');
    }
  }

  #count(): void {
    if (Date.now() - this.#hour.start >= 60 * 60 * 1000) this.#hour = { start: Date.now(), count: 0 };
    if (++this.#hour.count > this.#hourLimit) throw new Error(`the apps asked more than ${this.#hourLimit} times in an hour`);
  }

  #refuse(status: number, text: string): StateAnswer {
    return { status, headers: [['content-type', 'text/plain']], body: new TextEncoder().encode(text) };
  }
}
