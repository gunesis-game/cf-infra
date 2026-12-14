import { randomUUID } from 'node:crypto';
import type { AnswerHead } from '../relay/answer-head.ts';
import type { ReceivedQuestion } from '../relay/received-question.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { LogFile } from './log-file.ts';
import type { QuestionAnswerer } from './question-answerer.ts';
import type { SignIn } from './sign-in.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * The one WebSocket between this computer and the relay. Questions and answers go over it in both directions.
 * It opens when it is needed, and stays open while something here answers questions, or else while apps ask.
 */
export class RelayConnection {
  readonly #create: (token: string) => WebSocket;
  readonly #signIn: SignIn;
  readonly #log: LogFile;
  readonly #frames = new RelayFrames();
  /** Tells the relay that a new connection is from the same launcher as the earlier one. */
  readonly #itself = randomUUID();
  /** For the body of a question or an answer. A little less than the relay accepts, because the headers come on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  /** For all apps together. Keeps an app that asks without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  readonly #answerLimit = 10_000;
  readonly #idleLimit = 10 * 60 * 1000;
  /** The relay ends a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  readonly #pauses = { first: 1000, longest: 5 * 60 * 1000 };

  #socket: WebSocket | undefined;
  /** Resolves when the connection is open. Undefined if there is none. */
  #ready: Promise<WebSocket> | undefined;
  /** Who the relay takes the questions from. */
  #user: string | undefined;
  #since = 0;
  /** How many messages came. */
  #heard = 0;
  /** No attempt to connect comes before `next`. Every attempt can cost a request, so the pause doubles if they come soon after each other. */
  #attempt = { next: -Infinity, pause: 0 };

  /** The questions of apps here that have no answer yet. */
  readonly #waiting = new Map<number, PromiseWithResolvers<StateAnswer>>();
  #count = 0;
  #hour = { start: -Infinity, count: 0 };
  #asked = -Infinity;
  #answerer: QuestionAnswerer | undefined;
  /** How many questions are being answered here. */
  #answering = 0;

  /** Takes what opens a WebSocket to the relay with a token of the user. */
  constructor(create: (token: string) => WebSocket, signIn: SignIn, log: LogFile) {
    this.#create = create;
    this.#signIn = signIn;
    this.#log = log;
    setInterval(() => this.#check(), 60_000).unref();
  }

  /** Sends a question of an app here. Never throws an error. The contract says that the status is 503 if the data cannot be reached. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    if (body.length > this.#sizeLimit) return this.#refuse(413, 'This is too large.');
    this.#asked = Date.now();
    const id = ++this.#count;
    const answer = Promise.withResolvers<StateAnswer>();
    let late: NodeJS.Timeout | undefined;
    try {
      this.#limit();
      const socket = await this.#open();
      this.#waiting.set(id, answer);
      late = setTimeout(() => answer.reject(new Error('no answer came')), this.#answerLimit);
      this.#expect(socket, this.#frames.encode({ ...question, id }, body));
      const given = await answer.promise;
      if (given.status === 503) throw new Error('nobody answers now');
      return given;
    } catch (error) {
      this.#log.line(`${question.app} cannot reach its data: ${(error as Error).message}`);
      return this.#refuse(503, 'The data cannot be reached now.');
    } finally {
      clearTimeout(late);
      this.#waiting.delete(id);
    }
  }

  /** Takes what answers the questions that come in, from when an app runs that does, or undefined if it has gone. */
  answerWith(answerer: QuestionAnswerer | undefined): void {
    this.#answerer = answerer;
    void this.#check();
  }

  /** Also when the other side ended it, or does not react any more. */
  close(): void {
    const socket = this.#socket;
    this.#socket = this.#ready = this.#user = undefined;
    if (socket === undefined) return;
    // Otherwise the relay may not notice, and others wait for an answer.
    socket.close();
    for (const answer of this.#waiting.values()) answer.reject(new Error('the connection ended'));
    void this.#check();
  }

  /** Every minute, and when something changed. */
  async #check(): Promise<void> {
    if (this.#answerer === undefined) {
      if (Date.now() - this.#asked >= this.#idleLimit) this.close();
      return;
    }
    // A question can come at any moment. The relay reacts, so this also finds out whether the connection still works.
    try {
      this.#expect(await this.#open(), this.#itself);
    } catch (error) {
      this.#log.line(`not connected to the relay: ${(error as Error).message}`);
    }
  }

  /** Returns the WebSocket when it can be used. Opens a new one first if there is none, or it is for another user or too old. */
  async #open(): Promise<WebSocket> {
    const user = (await this.#signIn.identity())?.user;
    if (user === undefined) throw new Error('nobody is signed in');
    const old = Date.now() - this.#since >= this.#ageLimit && this.#waiting.size === 0 && this.#answering === 0;
    if (old || user !== this.#user) this.close();
    if (this.#ready === undefined) {
      const ready = this.#ready = this.#connect(user);
      ready.catch(() => this.#ready === ready && this.close());
    }
    return this.#ready;
  }

  async #connect(user: string): Promise<WebSocket> {
    const { next, pause } = this.#attempt;
    const { first, longest } = this.#pauses;
    const now = Date.now();
    if (now < next) throw new Error('the last attempt to connect was a moment ago');
    const following = now - next > longest ? first : Math.min(pause * 2, longest);
    this.#attempt = { next: now + following, pause: following };
    this.#user = user;
    this.#since = now;
    const socket = this.#socket = this.#create(await this.#signIn.token());
    socket.binaryType = 'arraybuffer';
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    socket.addEventListener('open', () => {
      // Before any question of an app here, which can be for the one that answers.
      if (this.#answerer !== undefined) socket.send(this.#itself);
      resolve();
    });
    const end = (): void => {
      reject(new Error('the relay cannot be reached'));
      if (socket === this.#socket) this.close();
    };
    socket.addEventListener('close', end);
    socket.addEventListener('error', end);
    socket.addEventListener('message', ({ data }) => {
      if (socket !== this.#socket) return;
      this.#heard++;
      if (data === 'taken') this.#taken();
      else if (data !== 'answering') this.#receive(data);
    });
    setTimeout(() => reject(new Error('the relay does not answer')), this.#answerLimit);
    await promise;
    this.#log.line('connected to the relay');
    return socket;
  }

  /** Sends something that the relay reacts to. If nothing at all comes, the connection is dead, and nothing else says so. */
  #expect(socket: WebSocket, message: string | Uint8Array<ArrayBuffer>): void {
    const before = this.#heard;
    socket.send(message);
    setTimeout(() => socket === this.#socket && this.#heard === before && this.close(), this.#answerLimit);
  }

  /** The app has to be started again to try again, so that two computers do not take turns. */
  #taken(): void {
    this.#answerer = undefined;
    this.#log.line('an app on another computer answers the questions already, so the one here gets none');
  }

  #receive(message: unknown): void {
    const { head, body } = this.#frames.decode(message)!;
    if (head.status === undefined) return void this.#answer(head as unknown as ReceivedQuestion, body);
    const { id, status, headers } = head as unknown as AnswerHead;
    this.#waiting.get(id)?.resolve({ status, headers, body });
  }

  async #answer(question: ReceivedQuestion, body: Uint8Array): Promise<void> {
    this.#answering++;
    try {
      if (this.#answerer === undefined) throw new Error('no app on this computer takes it');
      this.#reply(question, await this.#answerer.answer(question, body, this.#sizeLimit));
    } catch (error) {
      this.#log.line(`a question from the relay got no answer: ${(error as Error).message}`);
      this.#reply(question, this.#refuse(503, 'The data cannot be reached now.'));
    } finally {
      this.#answering--;
    }
  }

  #reply({ from, id }: ReceivedQuestion, { status, headers, body }: StateAnswer): void {
    // If the connection ended in the meantime, the relay takes the answer from the next one too.
    this.#ready?.then((socket) => socket.send(this.#frames.encode({ to: from, id, status, headers }, body)), () => {});
  }

  #limit(): void {
    if (Date.now() - this.#hour.start >= 60 * 60 * 1000) this.#hour = { start: Date.now(), count: 0 };
    if (++this.#hour.count > this.#hourLimit) throw new Error(`the apps asked more than ${this.#hourLimit} times in an hour`);
  }

  #refuse(status: number, text: string): StateAnswer {
    return { status, headers: [['content-type', 'text/plain']], body: new TextEncoder().encode(text) };
  }
}
