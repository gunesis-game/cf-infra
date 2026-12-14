import type { AnswerHead } from '../relay/answer-head.ts';
import type { ReceivedQuestion } from '../relay/received-question.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { ComputerKey } from './computer-key.ts';
import type { StateAnswer } from './state-answer.ts';

/** One WebSocket to the relay, from when it opens until it ends. Questions and answers go over it in both directions. */
export class RelayWebSocket {
  /** Who the relay takes the questions from. */
  readonly user: string;
  readonly #socket: WebSocket;
  readonly #key: ComputerKey;
  readonly #answer: (question: ReceivedQuestion, body: Uint8Array) => Promise<StateAnswer>;
  readonly #frames = new RelayFrames();
  readonly #ready = Promise.withResolvers<void>();
  readonly #closed = Promise.withResolvers<void>();
  readonly #waiting = new Map<number, PromiseWithResolvers<StateAnswer>>();
  readonly #since = Date.now();
  readonly #answerLimit = 10_000;
  /** The relay closes a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  #open = true;
  #count = 0;
  /** How many messages came. */
  #heard = 0;
  /** How many questions are not answered yet, in both directions. */
  #busy = 0;
  #finishing = false;

  /** Takes a WebSocket that is opening, and what answers the questions that come in. */
  constructor(socket: WebSocket, user: string, key: ComputerKey, answer: (question: ReceivedQuestion, body: Uint8Array) => Promise<StateAnswer>) {
    this.user = user;
    this.#socket = socket;
    this.#key = key;
    this.#answer = answer;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', ({ data }) => this.#open && this.#receive(data));
    socket.addEventListener('close', () => this.close());
    socket.addEventListener('error', () => this.close());
    const late = setTimeout(() => this.close(), this.#answerLimit);
    this.#ready.promise.then(() => clearTimeout(late), () => clearTimeout(late));
  }

  /** Resolves when the relay knows which computer this is. Rejects if that never happens. */
  get ready(): Promise<void> {
    return this.#ready.promise;
  }

  get closed(): Promise<void> {
    return this.#closed.promise;
  }

  /** Whether this can take new questions. */
  get usable(): boolean {
    return this.#open && Date.now() - this.#since < this.#ageLimit;
  }

  /** Rejects if no answer comes. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    const id = ++this.#count;
    const answer = Promise.withResolvers<StateAnswer>();
    const late = setTimeout(() => answer.reject(new Error('no answer came')), this.#answerLimit);
    this.#waiting.set(id, answer);
    this.#busy++;
    this.#expect(this.#frames.encode({ ...question, id }, body));
    try {
      return await answer.promise;
    } finally {
      clearTimeout(late);
      this.#waiting.delete(id);
      this.#done();
    }
  }

  /** Finds out whether this still works, and closes it if not. */
  ping(): void {
    this.#expect('ping');
  }

  /** Closes this after the last answer, in both directions. */
  finish(): void {
    this.#finishing = true;
    if (this.#busy === 0) this.close();
  }

  /** Ends this at once, also if the other side does not answer any more. Also called when the other side ended it. */
  close(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#socket.close();
    this.#ready.reject(new Error('the relay cannot be reached'));
    for (const answer of this.#waiting.values()) answer.reject(new Error('the connection ended'));
    this.#closed.resolve();
  }

  /** Sends something that the relay reacts to. If nothing at all comes, the connection is dead, and nothing else says so. */
  #expect(message: string | Uint8Array<ArrayBuffer>): void {
    const before = this.#heard;
    this.#socket.send(message);
    setTimeout(() => this.#heard === before && this.close(), this.#answerLimit);
  }

  #receive(message: unknown): void {
    this.#heard++;
    if (message === 'pong') return;
    if (message === 'ready') return this.#ready.resolve();
    // The first message of the relay is a text to sign.
    if (typeof message === 'string') return this.#socket.send(JSON.stringify({ computer: this.#key.public(), proof: this.#key.prove(JSON.parse(message).prove) }));
    const { head, body } = this.#frames.decode(message)!;
    if (head.status === undefined) return void this.#take(head as unknown as ReceivedQuestion, body);
    const { id, status, headers } = head as unknown as AnswerHead;
    this.#waiting.get(id)?.resolve({ status, headers, body });
  }

  async #take(question: ReceivedQuestion, body: Uint8Array): Promise<void> {
    this.#busy++;
    const { status, headers, body: content } = await this.#answer(question, body);
    this.#socket.send(this.#frames.encode({ to: question.from, id: question.id, status, headers }, content));
    this.#done();
  }

  #done(): void {
    this.#busy--;
    if (this.#finishing) this.finish();
  }
}
