import { randomUUID } from 'node:crypto';
import type { AnswerHead } from '../relay/answer-head.ts';
import type { ReceivedMessage } from '../relay/received-message.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { SentMessage } from '../relay/sent-message.ts';
import type { LogFile } from './log-file.ts';
import type { MessageAnswer } from './message-answer.ts';
import type { SignIn } from './sign-in.ts';
import type { Subscribers } from './subscribers.ts';

/**
 * The one WebSocket between this computer and the relay. Messages and answers go over it in both directions.
 * It opens when it is needed, and stays open while an app here is subscribed to a channel, or else while apps send.
 */
export class RelayConnection {
  readonly #create: (token: string) => WebSocket;
  readonly #signIn: SignIn;
  readonly #log: LogFile;
  readonly #frames = new RelayFrames();
  /** Tells the relay that a new connection is from the same launcher as the earlier one. */
  readonly #itself = randomUUID();
  /** For a message or the body of an answer. A little less than the relay accepts, because the rest comes on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  /** For all apps together. Keeps an app that sends without end from using up what Cloudflare includes. */
  readonly #hourLimit = 2000;
  readonly #answerLimit = 10_000;
  readonly #idleLimit = 10 * 60 * 1000;
  /** The relay ends a connection after an hour, so that Access checks the user again. */
  readonly #ageLimit = 50 * 60 * 1000;
  readonly #pauses = { first: 1000, longest: 5 * 60 * 1000 };

  #socket: WebSocket | undefined;
  /** Resolves when the connection is open. Undefined if there is none. */
  #ready: Promise<WebSocket> | undefined;
  /** Who the relay takes the messages from. */
  #user: string | undefined;
  #since = 0;
  /** How many messages came. */
  #heard = 0;
  /** No attempt to connect comes before `next`. Every attempt can cost a request, so the pause doubles if they come soon after each other. */
  #attempt = { next: -Infinity, pause: 0 };

  /** The messages of apps here that have no answer yet, and how many computers can still give one, as soon as the relay said so. */
  readonly #waiting = new Map<number, PromiseWithResolvers<MessageAnswer | undefined> & { left?: number }>();
  #count = 0;
  /** Whether the relay thinks that something is subscribed here. */
  #told = false;
  #hour = { start: -Infinity, count: 0 };
  #sent = -Infinity;
  #subscribers: Subscribers | undefined;
  /** How many messages are being answered here. */
  #answering = 0;

  /** Takes what opens a WebSocket to the relay with a token of the user. */
  constructor(create: (token: string) => WebSocket, signIn: SignIn, log: LogFile) {
    this.#create = create;
    this.#signIn = signIn;
    this.#log = log;
    setInterval(() => this.#check(), 60_000).unref();
  }

  /**
   * Sends a message of an app here, as the user who is signed in. Returns the first answer, or undefined if nobody is
   * subscribed to the channel. Throws an error if no answer came.
   */
  async send(channel: string, senderApp: string, state: string | Uint8Array): Promise<MessageAnswer | undefined> {
    const id = ++this.#count;
    const answer = Promise.withResolvers<MessageAnswer | undefined>();
    let late: NodeJS.Timeout | undefined;
    try {
      const body = typeof state === 'string' ? new TextEncoder().encode(state) : state;
      if (body.length > this.#sizeLimit) throw new Error('the message is too large');
      this.#limit();
      this.#sent = Date.now();
      const socket = await this.#open();
      this.#waiting.set(id, answer);
      late = setTimeout(() => answer.reject(new Error('it took too long')), this.#answerLimit);
      const message: SentMessage = { id, channel, senderApp, text: typeof state === 'string' };
      this.#expect(socket, this.#frames.encode(message, body));
      return await answer.promise;
    } catch (error) {
      this.#log.line(`a message of ${senderApp} got no answer: ${(error as Error).message}`);
      throw error;
    } finally {
      clearTimeout(late);
      this.#waiting.delete(id);
    }
  }

  /** Takes what has the subscribed apps. Also when one was added to it or removed. */
  subscribe(subscribers: Subscribers): void {
    this.#subscribers = subscribers;
    void this.#check();
  }

  /** Also when the other side ended it, or does not react any more. */
  close(): void {
    const socket = this.#socket;
    this.#socket = this.#ready = this.#user = undefined;
    this.#told = false;
    if (socket === undefined) return;
    // Otherwise the relay may not notice, and others wait for an answer.
    socket.close();
    for (const answer of this.#waiting.values()) answer.reject(new Error('the connection ended'));
    void this.#check();
  }

  /** Every minute, and when something changed. */
  async #check(): Promise<void> {
    if (!this.#subscribers?.list.length) {
      // The relay still has to hear once that the last one has gone.
      if (this.#told) this.#ready?.then((socket) => this.#tell(socket), () => {});
      if (Date.now() - this.#sent >= this.#idleLimit) this.close();
      return;
    }
    // A message can come at any moment. The relay reacts, so this also finds out whether the connection still works.
    try {
      this.#tell(await this.#open());
    } catch (error) {
      this.#log.line(`not connected to the relay: ${(error as Error).message}`);
    }
  }

  /** Says which apps are subscribed here. The relay takes this instead of what it knew before. */
  #tell(socket: WebSocket): void {
    const subscriptions = this.#subscribers?.list ?? [];
    this.#told = subscriptions.length > 0;
    this.#expect(socket, this.#frames.encode({ launcher: this.#itself, subscriptions }));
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
      // Before any message of an app here, which can be for one that is subscribed.
      if (this.#subscribers?.list.length) this.#tell(socket);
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
      this.#receive(data);
    });
    setTimeout(() => reject(new Error('the relay does not answer')), this.#answerLimit);
    await promise;
    this.#log.line('connected to the relay');
    return socket;
  }

  /** Sends something that the relay reacts to. If nothing at all comes, the connection is dead, and nothing else says so. */
  #expect(socket: WebSocket, message: Uint8Array<ArrayBuffer>): void {
    const before = this.#heard;
    socket.send(message);
    setTimeout(() => socket === this.#socket && this.#heard === before && this.close(), this.#answerLimit);
  }

  #receive(message: unknown): void {
    const { head, body } = this.#frames.decode(message)!;
    if (head.refused !== undefined) return this.#subscribers?.refuse(head.refused as string[]);
    if (head.channel !== undefined) return void this.#answer(head as unknown as ReceivedMessage, body);
    const waiting = this.#waiting.get(head.id as number);
    if (waiting === undefined) return;
    const { answer } = head as unknown as AnswerHead;
    // The first answer wins. The relay says how many computers got the message before any of them can answer.
    if (answer) return waiting.resolve({ ...answer, body });
    waiting.left = answer === null ? waiting.left! - 1 : head.subscribers as number;
    if (waiting.left > 0) return;
    if (answer === null) waiting.reject(new Error('every subscriber failed or stopped'));
    else waiting.resolve(undefined);
  }

  async #answer(message: ReceivedMessage, body: Uint8Array): Promise<void> {
    const { from, id, text } = message;
    let head: AnswerHead = { id, answer: null };
    let content: Uint8Array | undefined;
    this.#answering++;
    try {
      const state = text ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(body) : body;
      const { status, headers, body: given } = await this.#subscribers!.deliver(message, state, this.#sizeLimit);
      head = { id, answer: { status, headers } };
      content = given;
    } catch {
      // The log says why for each app.
    } finally {
      this.#answering--;
    }
    // If the connection ended in the meantime, the relay takes the answer from the next one too.
    this.#ready?.then((socket) => socket.send(this.#frames.encode({ to: from, ...head }, content)), () => {});
  }

  #limit(): void {
    if (Date.now() - this.#hour.start >= 60 * 60 * 1000) this.#hour = { start: Date.now(), count: 0 };
    if (++this.#hour.count > this.#hourLimit) throw new Error(`the apps sent more than ${this.#hourLimit} messages in an hour`);
  }
}
