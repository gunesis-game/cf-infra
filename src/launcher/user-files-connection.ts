import type { MessageAnswer } from '../relay/message-answer.ts';
import type { FilesOutcome } from './app/files-outcome.ts';
import type { RelayConnection } from './relay-connection.ts';

/**
 * Keeps the files of the user that apps have through the contract's `UserFiles`, through the relay, which keeps them in
 * Google Drive (docs/drive-channel.md). The app only learns the contract's answers: never how, where, or why not.
 */
export class UserFilesConnection {
  /** The channel that the relay answers itself. No app sends to it. */
  readonly channel = 'drive';
  readonly #relay: RelayConnection;
  /** What the relay takes in one message. */
  readonly #part = 4 * 1024 * 1024;

  constructor(relay: RelayConnection) {
    this.#relay = relay;
  }

  /** `app` is the package and `files` the interface, which together say whose files they are. The rules are checked already. */
  async use(app: string, files: string, use: 'read' | 'write' | 'list' | 'remove', name?: string, text?: string): Promise<FilesOutcome> {
    try {
      if (use === 'list') return this.#ok(await this.#ask({ list: { app, files } }), ({ body }) => ({ names: JSON.parse(new TextDecoder().decode(body)).names }));
      if (use === 'remove') return this.#ok(await this.#ask({ remove: { app, files, name } }), () => ({}));
      if (use === 'read') return await this.#read(app, files, name!);
      return await this.#write(app, files, name!, text!);
    } catch {
      // No connection, or no answer in time.
      return { reason: 'unavailable' };
    }
  }

  async #read(app: string, files: string, name: string): Promise<FilesOutcome> {
    let answer = await this.#ask({ read: { app, files, name } });
    if (answer.status === 404) return {};
    const parts: Uint8Array[] = [];
    for (;;) {
      if (answer.status !== 200) return this.#ok(answer, () => ({}));
      parts.push(answer.body);
      const next = this.#next(answer);
      if (next === undefined) return { text: Buffer.concat(parts).toString('utf8') };
      answer = await this.#ask({ read: { next } });
    }
  }

  /** Google keeps the file as it was until the last part has come. */
  async #write(app: string, files: string, name: string, text: string): Promise<FilesOutcome> {
    const bytes = Buffer.from(text, 'utf8');
    let answer = await this.#ask({ write: { app, files, name, size: bytes.length } }, bytes.subarray(0, this.#part));
    for (let offset = this.#part; answer.status === 202; offset += this.#part) {
      const next = this.#next(answer);
      if (next === undefined) return { reason: 'unavailable' };
      answer = await this.#ask({ write: { next } }, bytes.subarray(offset, offset + this.#part));
    }
    return this.#ok(answer, () => ({}));
  }

  /** The relay's answer as the contract's: 401 and 403 are not allowed, 507 is full, and the rest not available now. */
  #ok(answer: MessageAnswer, then: (answer: MessageAnswer) => FilesOutcome): FilesOutcome {
    if (answer.status === 200) return then(answer);
    if (answer.status === 401 || answer.status === 403) return { reason: 'not-allowed' };
    if (answer.status === 507) return { reason: 'full' };
    return { reason: 'unavailable' };
  }

  #next({ headers }: MessageAnswer): string | undefined {
    return headers.find(([header]) => header === 'x-next')?.[1];
  }

  /** Throws an error if the relay did not answer. */
  async #ask(line: object, body: Uint8Array = new Uint8Array()): Promise<MessageAnswer> {
    const head = new TextEncoder().encode(`${JSON.stringify(line)}\n`);
    const state = new Uint8Array(head.length + body.length);
    state.set(head);
    state.set(body, head.length);
    const answer = await this.#relay.send(this.channel, 'cf-infra', state);
    if (answer === undefined) throw new Error('the relay did not answer the channel drive');
    return answer;
  }
}
