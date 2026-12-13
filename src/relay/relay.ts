import type { AnswerHead } from './answer-head.ts';
import { closeCodes } from './close-codes.ts';
import type { DailyCount } from './daily-count.ts';
import { RelayFrames } from './relay-frames.ts';
import type { RelayMember } from './relay-member.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';
import type { SocketPair } from './socket-pair.ts';

/**
 * Passes requests from users' computers to the host, the one computer that runs the app for them, and the answers back.
 * Keeps nothing but the connections themselves and the count of the day, because Cloudflare removes the relay from
 * memory while nobody sends.
 */
export class Relay {
  readonly #state: RelayState;
  readonly #hostKey: string;
  readonly #open: () => SocketPair;
  readonly #count: DailyCount;
  readonly #frames = new RelayFrames();
  /** What a connection costs, in messages. */
  readonly #connectionCost = 20;
  /** Half of what Cloudflare accepts, also for the host. */
  readonly #limits = { user: 1024 * 1024, host: 16 * 1024 * 1024 };
  readonly #ageLimit = 60 * 60 * 1000;
  /** Per connection, so also per hour. What the host sends as the host does not count. */
  readonly #countLimit = 2000;
  /** Per user, without the host. Enough for two computers that are renewing their connection. */
  readonly #connectionLimit = 5;

  /** Takes the public key of the host, as base64url, what makes a connection, and what limits the use. */
  constructor(state: RelayState, hostKey: string, open: () => SocketPair, count: DailyCount) {
    this.#state = state;
    this.#hostKey = hostKey;
    this.#open = open;
    this.#count = count;
  }

  /** Only our own Worker can send this, after it verified the user. The status is 429 if the relay is closed for the day. */
  async fetch(request: Request): Promise<Response> {
    const identity = JSON.parse(decodeURIComponent(request.headers.get('x-identity') ?? 'null'));
    if (identity === null) return new Response(null, { status: 401 });
    if (!this.#count.take(this.#connectionCost)) return this.#closeAll();
    const { socket, response } = this.#open();
    const since = Date.now();
    const tag = `user:${identity.user}`;
    const others = this.#openSockets(tag).filter((other) => !this.#member(other).host).toSorted((a, b) => this.#member(a).since - this.#member(b).since);
    for (const old of others.slice(0, Math.max(others.length + 1 - this.#connectionLimit, 0))) old.close(closeCodes.old, 'too many connections');
    const id = crypto.randomUUID();
    this.#state.acceptWebSocket(socket, [tag, `id:${id}`]);
    this.#remember(socket, { id, since, identity, count: 0, host: false });
    return response;
  }

  async webSocketMessage(socket: RelaySocket, message: string | ArrayBuffer): Promise<void> {
    // Every message that arrives is charged, also one that is refused.
    if (!this.#count.take(1)) return void this.#closeAll();
    const member = this.#member(socket);
    // A connection that is being closed can still have messages on the way.
    if (socket.readyState !== 1) return;
    if (this.#isOld(member)) return socket.close(closeCodes.old, 'sign in again');
    const frame = this.#frames.decode(message);
    const answers = frame?.head.status !== undefined;
    if (!member.host || !(message === 'ping' || answers)) {
      if (member.count >= this.#countLimit) return socket.close(closeCodes.tooMany, 'too many messages');
      this.#remember(socket, { ...member, count: member.count + 1 });
    }
    // Not answered by Cloudflare itself, which it could do, because the count would miss that.
    if (message === 'ping') return socket.send('pong');
    if (typeof message === 'string') return this.#fromCandidate(socket, message);
    if (frame === undefined) return socket.close(closeCodes.wrong, 'not a request');
    if (!answers) return this.#ask(socket, member, frame, message.byteLength);
    // Another computer can have become the host a moment ago.
    if (member.host) this.#tell(frame, message.byteLength);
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
    const open = this.#openSockets();
    if (open.length > 0) console.error('the relay is closed until midnight (UTC), because it was used as much as it may be on one day');
    for (const socket of open) socket.close(closeCodes.full, 'closed until midnight (UTC)');
    return new Response(null, { status: 429 });
  }

  #ask(socket: RelaySocket, member: RelayMember, frame: { head: Record<string, unknown>; body: Uint8Array }, size: number): void {
    if (!Number.isSafeInteger(frame.head.id)) return socket.close(closeCodes.wrong, 'not a request');
    const id = frame.head.id as number;
    if (size > this.#limits.user) return this.#answer(socket, { id, status: 413, headers: [] });
    try {
      // The relay's own values come last, so that a message cannot replace them.
      const question = this.#frames.encode({ ...frame.head, from: member.id, identity: member.identity }, frame.body);
      const host = this.#host();
      if (host !== undefined) return host.send(question);
    } catch {
      // The connection of the host ended just now.
    }
    this.#answer(socket, { id, status: 503, headers: [] });
  }

  #tell(frame: { head: Record<string, unknown>; body: Uint8Array }, size: number): void {
    const { to, id, status, headers } = frame.head as unknown as AnswerHead & { to: string };
    // The user can have gone already.
    const [socket] = this.#openSockets(`id:${to}`);
    if (socket === undefined) return;
    const tooLarge = size > this.#limits.host;
    this.#answer(socket, tooLarge ? { id, status: 503, headers: [] } : { id, status, headers }, tooLarge ? undefined : frame.body);
  }

  /** Text is only from a computer that wants to be the host: first that it does, and then the proof. */
  async #fromCandidate(socket: RelaySocket, message: string): Promise<void> {
    const { host, proof } = this.#parse(message);
    const { nonce, ...member } = this.#member(socket);
    if (host === true) {
      const next = crypto.randomUUID();
      this.#remember(socket, { ...member, nonce: next });
      return socket.send(JSON.stringify({ prove: next }));
    }
    if (nonce === undefined) return socket.close(closeCodes.wrong, 'not a request');
    // Every text is good for one proof.
    this.#remember(socket, member);
    const proved = await this.#signed(nonce, proof);
    if (socket.readyState !== 1) return;
    // The newest one counts, because an older one can be dead without anyone knowing.
    if (proved) for (const other of this.#hosts()) if (other !== socket) this.#setHost(other, false);
    this.#setHost(socket, proved);
  }

  /** The connection stays open in any case, because the apps on that computer use it too. */
  #setHost(socket: RelaySocket, host: boolean): void {
    // The connection can have sent something else during the check.
    this.#remember(socket, { ...this.#member(socket), host });
    socket.send(JSON.stringify({ host }));
  }

  #parse(message: string): { host?: unknown; proof?: unknown } {
    try {
      return JSON.parse(message) ?? {};
    } catch {
      return {};
    }
  }

  async #signed(nonce: string, proof: unknown): Promise<boolean> {
    try {
      const key = await crypto.subtle.importKey('raw', this.#bytes(this.#hostKey), { name: 'Ed25519' }, false, ['verify']);
      return await crypto.subtle.verify({ name: 'Ed25519' }, key, this.#bytes(String(proof)), new TextEncoder().encode(`cf-infra host ${nonce}`));
    } catch {
      return false;
    }
  }

  #host(): RelaySocket | undefined {
    const [host] = this.#hosts();
    if (host === undefined || !this.#isOld(this.#member(host))) return host;
    host.close(closeCodes.old, 'sign in again');
    return undefined;
  }

  /** The connections that proved to be the host. */
  #hosts(): RelaySocket[] {
    return this.#openSockets().filter((socket) => this.#member(socket).host);
  }

  #openSockets(tag?: string): RelaySocket[] {
    return this.#state.getWebSockets(tag).filter(({ readyState }) => readyState === 1);
  }

  #answer(socket: RelaySocket, head: AnswerHead, body?: Uint8Array): void {
    try {
      socket.send(this.#frames.encode(head, body));
    } catch {
      // The user has gone.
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
