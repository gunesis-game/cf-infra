import type { Channel } from './channel.ts';
import { closeCodes } from './close-codes.ts';
import type { DailyCount } from './daily-count.ts';
import type { DriveChannel } from './drive-channel.ts';
import type { DriveConnection } from './drive-connection.ts';
import { RelayFrames } from './relay-frames.ts';
import type { RelayMember } from './relay-member.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';
import type { SocketPair } from './socket-pair.ts';
import type { Subscription } from './subscription.ts';

/**
 * Passes messages and answers between computers. All connections are alike. A message goes to every computer where an
 * app is subscribed to its channel, and an answer to the connection that sent the message.
 * Keeps nothing of them but the connections themselves and the count of the day, because Cloudflare removes the relay
 * from memory while nobody sends. The channel `drive` is the one exception: the relay answers it itself, and keeps the
 * manifest of its files.
 */
export class Relay {
  readonly #state: RelayState;
  readonly #open: () => SocketPair;
  readonly #count: DailyCount;
  readonly #drive: DriveChannel;
  readonly #frames = new RelayFrames();
  /** What a connection costs, in messages. */
  readonly #connectionCost = 20;
  /** Half of what Cloudflare accepts. */
  readonly #sizeLimit = 16 * 1024 * 1024;
  readonly #ageLimit = 60 * 60 * 1000;
  /** Per connection, so also per hour. Answers do not count. */
  readonly #countLimit = 2000;
  /** A computer says every minute what is subscribed there. After this time without that, it has gone. */
  readonly #subscribedLimit = 150_000;
  /** The length of the channels of a connection, as JSON. Cloudflare keeps 16 KB with a connection, at two bytes for some characters. */
  readonly #channelsLimit = 6000;
  /** Per user. Every HTTP request to a channel has one too, as long as it waits for an answer. */
  readonly #connectionLimit = 20;
  /** The sealed copy of Google Drive that a launcher brings. Cloudflare keeps 16 KB with a connection. */
  readonly #sealedLimit = 2000;

  /** Takes what makes a connection, what limits the use, and what answers the channel `drive`. */
  constructor(state: RelayState, open: () => SocketPair, count: DailyCount, drive: DriveChannel) {
    this.#state = state;
    this.#open = open;
    this.#count = count;
    this.#drive = drive;
  }

  /** Only our own Worker can send this, after it verified the user. The status is 429 if the relay is closed for the day, or for what may only use a share of it. */
  async fetch(request: Request): Promise<Response> {
    const identity = JSON.parse(decodeURIComponent(request.headers.get('x-identity') ?? 'null'));
    if (identity === null) return new Response(null, { status: 401 });
    const share = Number(request.headers.get('x-share') ?? 1);
    const use = this.#count.open(this.#connectionCost, share);
    // The others can go on when only a share is used up.
    if (use === undefined) return share < 1 ? new Response(null, { status: 429 }) : this.#closeAll();
    const subscribed = this.#subscribed();
    // Those with a subscribed app stay the longest, because nobody else can answer instead.
    const others = this.#find((member) => member.identity.user === identity.user)
      .sort((a, b) => Number(subscribed.includes(b)) - Number(subscribed.includes(a)));
    for (const old of others.slice(this.#connectionLimit - 1)) this.#close(old, closeCodes.old, 'too many connections');
    const { socket, response } = this.#open();
    this.#state.acceptWebSocket(socket);
    // Passed on by our Worker as the launcher sent it. Only the relay can open it, and checks then whose it is.
    const sealed = request.headers.get('x-drive');
    const drive = sealed !== null && sealed.length <= this.#sealedLimit ? { sealed } : undefined;
    this.#remember(socket, { id: crypto.randomUUID(), since: Date.now(), identity, count: 0, use, drive });
    return response;
  }

  async webSocketMessage(socket: RelaySocket, message: string | ArrayBuffer): Promise<void> {
    // Every message that arrives is charged, also one that is refused.
    if (!this.#count.take(socket)) return void this.#closeAll();
    // A connection that is being closed can still have messages on the way.
    if (socket.readyState !== 1) return;
    const member = this.#member(socket);
    if (this.#isOld(member)) return this.#close(socket, closeCodes.old, 'sign in again');
    const frame = this.#frames.decode(message);
    if (frame === undefined || (message as ArrayBuffer).byteLength > this.#sizeLimit) return this.#refuse(socket);
    const { head, body } = frame;
    // Only who got the message knows this address, so nobody else can answer it. The one who sent it can have gone already.
    if (head.answer !== undefined) return void this.#send(this.#find(({ id }) => id === head.to)[0], new Uint8Array(message as ArrayBuffer));
    if (member.count >= this.#countLimit) return this.#close(socket, closeCodes.tooMany, 'too many messages');
    this.#remember(socket, { ...member, count: member.count + 1 });
    if (head.subscriptions !== undefined) return this.#subscribe(socket, head);
    if (!Number.isSafeInteger(head.id)) return this.#refuse(socket);
    if (head.channel === this.#drive.name) return this.#toDrive(socket, head.id as number, body);
    // The relay's own values come last, so that a message cannot replace them.
    const passed = this.#frames.encode({ ...head, from: member.id, identity: member.identity }, body);
    const subscribers = this.#subscribed().filter((other) => this.#member(other).subscribed!.channels.some(({ name }) => name === head.channel));
    this.#send(socket, this.#frames.encode({ id: head.id, subscribers: subscribers.filter((other) => this.#send(other, passed)).length }));
  }

  webSocketClose(socket: RelaySocket): void {
    this.#count.release(socket);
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
    for (const socket of open) this.#close(socket, closeCodes.full, 'closed until midnight (UTC)');
    return new Response(null, { status: 429 });
  }

  /** Answers like a subscriber would, or lets another launcher answer that has a file. */
  async #toDrive(socket: RelaySocket, id: number, state: Uint8Array): Promise<void> {
    const others = (): DriveConnection[] => this.#find(({ follows }) => follows === true).filter((other) => other !== socket).map((other) => this.#driveConnection(other));
    const answer = await this.#drive.answer(this.#driveConnection(socket), others, id, state);
    if (answer !== undefined) this.#send(socket, this.#frames.encode({ id, answer: { status: answer.status, headers: answer.headers } }, answer.body));
  }

  #driveConnection(socket: RelaySocket): DriveConnection {
    const { id, identity, drive } = this.#member(socket);
    // The connection can have ended while Google answered.
    const remember = (change: Partial<RelayMember>): void => {
      if (socket.readyState === 1) this.#remember(socket, { ...this.#member(socket), ...change });
    };
    return {
      id,
      identity,
      access: drive,
      keep: (access) => remember({ drive: access }),
      follow: () => remember({ follows: true }),
      send: (head, body) => this.#send(socket, this.#frames.encode(head, body)),
    };
  }

  #refuse(socket: RelaySocket): void {
    this.#close(socket, closeCodes.wrong, 'not something that a launcher sends');
  }

  #close(socket: RelaySocket, code: number, reason: string): void {
    this.#count.release(socket);
    socket.close(code, reason);
  }

  /**
   * Takes everything that is subscribed on that computer now, instead of what it said before, and says which apps are
   * refused. Nobody can take a channel away from an app that is subscribed, so others come first.
   */
  #subscribe(socket: RelaySocket, { launcher, subscriptions }: Record<string, unknown>): void {
    const wanted = subscriptions as Subscription[];
    const texts = Array.isArray(wanted) ? [launcher, ...wanted.flatMap((one) => [one?.app, one?.kind, one?.name])] : [undefined];
    if (texts.some((text) => typeof text !== 'string') || (launcher as string).length > 100) return this.#refuse(socket);
    // The same launcher can have a new connection. The earlier one can still answer, but gets no messages any more.
    const [own, others] = [true, false].map((same) => this.#subscribed().filter((other) => (this.#member(other).subscribed!.launcher === launcher) === same));
    for (const earlier of own) this.#remember(earlier, { ...this.#member(earlier), subscribed: undefined });
    const taken = others.flatMap((other) => this.#member(other).subscribed!.channels);
    const channels: Channel[] = [];
    const refused: string[] = [];
    for (const { app, kind, name } of wanted) {
      // Nobody can subscribe to `drive`, because the relay answers it.
      const excluded = name === this.#drive.name || [...taken, ...channels].some((other) => other.name === name && (other.kind !== 'group' || kind !== 'group'));
      const known = channels.some((other) => other.name === name);
      if (excluded || (!known && JSON.stringify([...channels, { kind, name }]).length > this.#channelsLimit)) refused.push(app);
      else if (!known) channels.push({ kind, name });
    }
    this.#remember(socket, { ...this.#member(socket), subscribed: { launcher: launcher as string, at: Date.now(), channels } });
    this.#send(socket, this.#frames.encode({ refused }));
  }

  /** The connections of computers that still say what is subscribed there. An open one can be dead without anyone knowing. */
  #subscribed(): RelaySocket[] {
    return this.#find(({ subscribed }) => subscribed !== undefined && Date.now() - subscribed.at < this.#subscribedLimit);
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
  #send(socket: RelaySocket | undefined, message: Uint8Array<ArrayBuffer>): boolean {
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
}
