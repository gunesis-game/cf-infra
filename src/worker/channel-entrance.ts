import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import { closeCodes } from '../relay/close-codes.ts';
import { FirstAnswer } from '../relay/first-answer.ts';
import type { MessageAnswer } from '../relay/message-answer.ts';
import { RelayFrames } from '../relay/relay-frames.ts';
import type { SentMessage } from '../relay/sent-message.ts';
import { Refusal } from './refusal.ts';
import type { RelayConnector } from './relay-connector.ts';

/**
 * Makes a message of the body of an HTTP request, and an HTTP response of the answer. To the relay, it is a connection
 * like that of a launcher. Never looks at what is sent. Each request has a connection of its own, because a Worker
 * cannot share one between requests.
 */
export class ChannelEntrance {
  /** What the addresses of channels start with. */
  readonly path = '/channels/';
  /** The relay answers this one itself, for the files of the users (docs/drive.md). */
  readonly #own = 'drive';
  readonly #relay: RelayConnector;
  readonly #frames = new RelayFrames();
  readonly #sizeLimit = 1024 * 1024;
  /** As long as an app waits for the answer to its message. */
  readonly #timeLimit = 10_000;
  readonly #textTypes = /^\s*(text\/[^;\s]+|application\/json)\s*(;\s*charset="?utf-8"?\s*)?$/i;

  constructor(relay: RelayConnector) {
    this.#relay = relay;
  }

  async send(request: Request, identity: Identity): Promise<Response> {
    const channel = this.#channel(new URL(request.url).pathname);
    if (channel === this.#own) throw new Refusal(403, 'only the launcher sends to this channel');
    const text = this.#textTypes.test(request.headers.get('content-type') ?? '');
    const answer = await this.#ask({ id: 1, channel, text }, await this.#body(request), identity);
    if (answer === undefined) throw new Refusal(503, 'nobody is subscribed to this channel');
    const type = answer.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1];
    // Other headers could set cookies for our address, or change how it works.
    const headers = { ...(type === undefined ? {} : { 'content-type': type }), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
    // Some statuses may have no body, and then the app gave none.
    return new Response(answer.body.length > 0 ? answer.body as Uint8Array<ArrayBuffer> : null, { status: answer.status, headers });
  }

  async #ask(message: SentMessage, body: Uint8Array, identity: Identity): Promise<MessageAnswer | undefined> {
    const answer = new FirstAnswer();
    const { webSocket } = await this.#relay.connect(identity) as Response & { webSocket: WebSocket & { accept(): void } };
    webSocket.binaryType = 'arraybuffer';
    webSocket.addEventListener('message', ({ data }) => {
      const { head, body } = this.#frames.decode(data)!;
      // This connection also gets nothing else, because nothing is subscribed here.
      answer.receive(head, body);
    });
    webSocket.addEventListener('close', ({ code }) => {
      answer.fail(code === closeCodes.full ? new Refusal(429, 'the relay closed, because it was used as much as it may be on one day') : new Refusal(502, 'the connection to the relay ended'));
    });
    const late = setTimeout(() => answer.fail(new Refusal(504, 'no answer came in time, but an app may have handled this')), this.#timeLimit);
    try {
      webSocket.accept();
      webSocket.send(this.#frames.encode(message, body));
      return await answer.promise;
    } catch (error) {
      throw error instanceof Refusal ? error : new Refusal(502, (error as Error).message);
    } finally {
      clearTimeout(late);
      webSocket.close();
    }
  }

  #channel(pathname: string): string {
    try {
      const name = decodeURIComponent(pathname.slice(this.path.length));
      if (name !== '') return name;
    } catch {
      // Not a name that anyone can write.
    }
    throw new Refusal(404, 'not found');
  }

  /** Stops reading at the limit, because the size that a request says can be missing. */
  async #body(request: Request): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of request.body ?? []) {
      size += part.length;
      if (size > this.#sizeLimit) throw new Refusal(413, 'the body is larger than 1 MiB');
      parts.push(part);
    }
    const body = new Uint8Array(size);
    let start = 0;
    for (const part of parts) {
      body.set(part, start);
      start += part.length;
    }
    return body;
  }
}
