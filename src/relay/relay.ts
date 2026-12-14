import { closeCodes } from './close-codes.ts';
import type { DailyCount } from './daily-count.ts';
import { RelayFrames } from './relay-frames.ts';
import type { RelayMember } from './relay-member.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';
import type { SocketPair } from './socket-pair.ts';

/**
 * Passes questions and answers between computers. All connections are alike: each says which computer it is from, can
 * ask, and can answer. Questions go to the one computer that was chosen for them, and answers to the connection that asked.
 * Keeps nothing but the connections themselves and the count of the day, because Cloudflare removes the relay from
 * memory while nobody sends.
 */
export class Relay {
  readonly #state: RelayState;
  readonly #computer: string;
  readonly #open: () => SocketPair;
  readonly #count: DailyCount;
  readonly #frames = new RelayFrames();
  /** What a connection costs, in messages. */
  readonly #connectionCost = 20;
  /** Half of what Cloudflare accepts. */
  readonly #sizeLimit = 16 * 1024 * 1024;
  readonly #ageLimit = 60 * 60 * 1000;
  /** Per connection, so also per hour. Answers do not count. */
  readonly #countLimit = 2000;
  /** Per user. Enough for two computers that are renewing their connection. */
  readonly #connectionLimit = 5;

  /** Takes the public key of the computer that gets the questions, what makes a connection, and what limits the use. */
  constructor(state: RelayState, computer: string, open: () => SocketPair, count: DailyCount) {
    this.#state = state;
    this.#computer = computer;
    this.#open = open;
    this.#count = count;
  }

  /** Only our own Worker can send this, after it verified the user. The status is 429 if the relay is closed for the day. */
  async fetch(request: Request): Promise<Response> {
    const identity = JSON.parse(decodeURIComponent(request.headers.get('x-identity') ?? 'null'));
    if (identity === null) return new Response(null, { status: 401 });
    if (!this.#count.take(this.#connectionCost)) return this.#closeAll();
    const others = this.#find((member) => member.identity.user === identity.user);
    for (const old of others.slice(this.#connectionLimit - 1)) old.close(closeCodes.old, 'too many connections');
    const { socket, response } = this.#open();
    const nonce = crypto.randomUUID();
    this.#state.acceptWebSocket(socket);
    this.#remember(socket, { id: crypto.randomUUID(), since: Date.now(), identity, count: 0, nonce });
    socket.send(JSON.stringify({ prove: nonce }));
    return response;
  }

  async webSocketMessage(socket: RelaySocket, message: string | ArrayBuffer): Promise<void> {
    // Every message that arrives is charged, also one that is refused.
    if (!this.#count.take(1)) return void this.#closeAll();
    // A connection that is being closed can still have messages on the way.
    if (socket.readyState !== 1) return;
    const member = this.#member(socket);
    if (this.#isOld(member)) return socket.close(closeCodes.old, 'sign in again');
    const frame = this.#frames.decode(message);
    if (frame?.head.status === undefined) {
      if (member.count >= this.#countLimit) return socket.close(closeCodes.tooMany, 'too many messages');
      this.#remember(socket, { ...member, count: member.count + 1 });
    }
    // Not answered by Cloudflare itself, which it could do, because the count would miss that.
    if (message === 'ping') return socket.send('pong');
    if (typeof message === 'string') return this.#identify(socket, message);
    if (frame === undefined || !Number.isSafeInteger(frame.head.id) || message.byteLength > this.#sizeLimit) return socket.close(closeCodes.wrong, 'not a question or an answer');
    const { id, to, status } = frame.head;
    // Only who got the question knows this address, so nobody else can answer it. The one who asked can have gone already.
    if (status !== undefined) return void this.#send(this.#find((other) => other.id === to)[0], new Uint8Array(message));
    // The relay's own values come last, so that a message cannot replace them.
    const question = this.#frames.encode({ ...frame.head, from: member.id, identity: member.identity }, frame.body);
    // The newest connection of that computer, because an older one can be dead without anyone knowing.
    const [target] = this.#find(({ computer }) => computer === this.#computer);
    if (!this.#send(target, question)) this.#send(socket, this.#frames.encode({ id, status: 503, headers: [] }));
  }

  webSocketClose(socket: RelaySocket): void {
    try {
      socket.close();
    } catch {
      // Closed on both sides already.
    }
  }

  webSocketError(socket: RelaySocket): void {
    this.webSocketClose(socket);
  }

  /** A connection that stays open could still send, which costs something even if nobody listens. */
  #closeAll(): Response {
    const open = this.#state.getWebSockets().filter(({ readyState }) => readyState === 1);
    if (open.length > 0) console.error('the relay is closed until midnight (UTC), because it was used as much as it may be on one day');
    for (const socket of open) socket.close(closeCodes.full, 'closed until midnight (UTC)');
    return new Response(null, { status: 429 });
  }

  /** The first message of every computer says which one it is. */
  async #identify(socket: RelaySocket, message: string): Promise<void> {
    const { nonce, ...member } = this.#member(socket);
    // Every text is good for one proof.
    this.#remember(socket, member);
    const computer = nonce === undefined ? undefined : await this.#proved(nonce, message);
    if (computer === undefined) return socket.close(closeCodes.wrong, 'not a proof');
    // The connection can have sent something else during the check.
    this.#remember(socket, { ...this.#member(socket), computer });
    this.#send(socket, 'ready');
  }

  /** Returns the public key of the computer, if it signed the text. */
  async #proved(nonce: string, message: string): Promise<string | undefined> {
    try {
      const { computer, proof } = JSON.parse(message);
      const key = await crypto.subtle.importKey('raw', this.#bytes(computer), { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'Ed25519' }, key, this.#bytes(proof), new TextEncoder().encode(`cf-infra ${nonce}`)) ? computer : undefined;
    } catch {
      return undefined;
    }
  }

  /** The open connections that this is true for, the newest first. */
  #find(wanted: (member: RelayMember) => boolean): RelaySocket[] {
    return this.#state.getWebSockets()
      .filter((socket) => socket.readyState === 1)
      .map((socket) => ({ socket, member: this.#member(socket) }))
      .filter(({ member }) => !this.#isOld(member) && wanted(member))
      .sort((a, b) => b.member.since - a.member.since)
      .map(({ socket }) => socket);
  }

  /** Returns false if there is no such connection, or it ended just now. */
  #send(socket: RelaySocket | undefined, message: string | Uint8Array<ArrayBuffer>): boolean {
    try {
      socket?.send(message);
      return socket !== undefined;
    } catch {
      return false;
    }
  }

  #isOld({ since }: RelayMember): boolean {
    return Date.now() - since > this.#ageLimit;
  }

  #member(socket: RelaySocket): RelayMember {
    return socket.deserializeAttachment() as RelayMember;
  }

  #remember(socket: RelaySocket, member: RelayMember): void {
    socket.serializeAttachment(member);
  }

  #bytes(text: string): Uint8Array<ArrayBuffer> {
    return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (character) => character.charCodeAt(0));
  }
}
