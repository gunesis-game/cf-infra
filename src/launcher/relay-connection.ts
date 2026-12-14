import type { AnswerHead } from '../relay/answer-head.ts';
import type { HostQuestion } from '../relay/host-question.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { StateQuestion } from '../relay/state-question.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * One WebSocket to the relay, from when it opens until it ends. It belongs to one user, and is either for the host or
 * not. If any of that has to change, `RelayClient` makes a new one.
 */
export class RelayConnection {
  readonly user: string;
  /** Whether the relay took this computer as the host. Undefined if this connection is not for the host. */
  accepted: boolean | undefined;
  /** The relay took this computer as the host, and then another one. */
  replaced = false;
  open = true;
  readonly #socket: WebSocket;
  readonly #prove: ((nonce: string) => string) | undefined;
  readonly #take: (question: HostQuestion, body: Uint8Array) => void;
  readonly #frames = new RelayFrames();
  readonly #ready = Promise.withResolvers<void>();
  readonly #closed = Promise.withResolvers<void>();
  readonly #waiting = new Map<number, PromiseWithResolvers<StateAnswer>>();
  readonly #since = Date.now();
  readonly #answerLimit = 10_000;
  readonly #idleLimit = 10 * 60 * 1000;
  /** The relay closes a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  #count = 0;
  /** How many messages came. */
  #heard = 0;
  #finishing = false;
  #idle: NodeJS.Timeout | undefined;

  /** Takes what signs the proof, only if this is for the host, and what takes the requests that then come in. */
  constructor(socket: WebSocket, user: string, prove: ((nonce: string) => string) | undefined, take: (question: HostQuestion, body: Uint8Array) => void) {
    this.user = user;
    this.#socket = socket;
    this.#prove = prove;
    this.#take = take;
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('open', () => prove ? socket.send('{"host":true}') : this.#ready.resolve());
    socket.addEventListener('message', ({ data }) => this.open && this.#receive(data));
    socket.addEventListener('close', () => this.close());
    socket.addEventListener('error', () => this.close());
    this.#used();
    const late = setTimeout(() => this.close(), this.#answerLimit);
    this.#ready.promise.then(() => clearTimeout(late), () => clearTimeout(late));
  }

  /** Resolves when this can be used, which for the host is after the relay checked the proof. Rejects if that never happens. */
  get ready(): Promise<void> {
    return this.#ready.promise;
  }

  get closed(): Promise<void> {
    return this.#closed.promise;
  }

  /** Whether this can take new requests. */
  get usable(): boolean {
    return this.open && Date.now() - this.#since < this.#ageLimit;
  }

  /** Sends a request of an app. Rejects if no answer comes. */
  async ask(question: Omit<StateQuestion, 'id'>, body: Uint8Array): Promise<StateAnswer> {
    const id = ++this.#count;
    const answer = Promise.withResolvers<StateAnswer>();
    this.#waiting.set(id, answer);
    const late = setTimeout(() => answer.reject(new Error('no answer came')), this.#answerLimit);
    this.#expect(() => this.#socket.send(this.#frames.encode({ ...question, id }, body)));
    this.#used();
    try {
      return await answer.promise;
    } finally {
      clearTimeout(late);
      this.#waiting.delete(id);
      if (this.#finishing) this.finish();
    }
  }

  /** Sends the answer to a request that came in. */
  answer({ from, id }: HostQuestion, { status, headers, body }: StateAnswer): void {
    this.#socket.send(this.#frames.encode({ to: from, id, status, headers }, body));
  }

  /** Finds out whether this still works, and closes it if not. */
  ping(): void {
    this.#expect(() => this.#socket.send('ping'));
  }

  /** Closes this after the last answer. */
  finish(): void {
    this.#finishing = true;
    if (this.#waiting.size === 0) this.close();
  }

  /** Ends this at once, also if the other side does not answer any more. Also called when the other side ended it. */
  close(): void {
    if (!this.open) return;
    this.open = false;
    clearTimeout(this.#idle);
    this.#socket.close();
    this.#ready.reject(new Error('the relay cannot be reached'));
    for (const answer of this.#waiting.values()) answer.reject(new Error('the connection ended'));
    this.#closed.resolve();
  }

  /** Closes this when no app asks for a while. The host stays connected, because a request can come at any moment. */
  #used(): void {
    clearTimeout(this.#idle);
    if (this.#prove === undefined) this.#idle = setTimeout(() => this.finish(), this.#idleLimit);
  }

  /** Sends something that the relay reacts to. If nothing at all comes, the connection is dead, and nothing else says so. */
  #expect(send: () => void): void {
    const before = this.#heard;
    send();
    setTimeout(() => this.#heard === before && this.close(), this.#answerLimit);
  }

  #receive(message: unknown): void {
    this.#heard++;
    if (message === 'pong') return;
    if (typeof message === 'string') return this.#told(JSON.parse(message));
    const frame = this.#frames.decode(message);
    if (frame === undefined) return;
    if (frame.head.from !== undefined) return this.#take(frame.head as unknown as HostQuestion, frame.body);
    const { id, status, headers } = frame.head as unknown as AnswerHead;
    this.#waiting.get(id)?.resolve({ status, headers, body: frame.body });
  }

  /** The relay first sends a text to sign, then whether this is the host, and again if that changes. */
  #told({ prove, host }: { prove?: string; host?: boolean }): void {
    if (prove !== undefined) return this.#socket.send(JSON.stringify({ proof: this.#prove!(prove) }));
    this.replaced = this.accepted === true && !host;
    this.accepted = host;
    this.#ready.resolve();
  }
}
