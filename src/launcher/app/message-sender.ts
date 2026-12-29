import type { FromApp } from './from-app.ts';
import type { ShareUse } from './share-use.ts';
import type { ToApp } from './to-app.ts';

/** Hands what the app sends, keeps and shares over to the launcher, which has the connection, and waits for the answers. */
export class MessageSender {
  readonly #send: (message: FromApp) => void;
  readonly #waiting = new Map<number, (outcome: ToApp & { type: 'produced' | 'filed' | 'shared' }) => void>();
  readonly #withoutBody = [204, 205, 304];
  #count = 0;

  constructor(send: (message: FromApp) => void) {
    this.#send = send;
  }

  /** Does not say who the user is, because the relay does. Returns undefined if nobody is subscribed. */
  async send(channel: string, state: string | Uint8Array): Promise<Response | undefined> {
    const { answer, error } = await this.#ask((id) => ({ type: 'produce', id, channel, state })) as ToApp & { type: 'produced' };
    if (error !== undefined) throw new Error(`the channel "${channel}" gave no answer: ${error}`);
    if (answer === undefined) return undefined;
    const { status, headers, body } = answer;
    return new Response(this.#withoutBody.includes(status) ? null : body as Uint8Array<ArrayBuffer>, { status, headers });
  }

  /** Throws the contract's error with a `reason` if the files are not available. */
  async files(files: string, use: 'read' | 'write' | 'list' | 'remove', name?: string, text?: string): Promise<ToApp & { type: 'filed' }> {
    const outcome = await this.#ask((id) => ({ type: 'files', id, files, use, name, text })) as ToApp & { type: 'filed' };
    if (outcome.reason !== undefined) throw Object.assign(new Error(`the files of the user are not available: ${outcome.reason}`), { reason: outcome.reason });
    return outcome;
  }

  /** Throws the contract's error with a `reason` if the file cannot be fetched, and one without it if the app asked for something wrong. */
  async share(share: string, use: ShareUse): Promise<ToApp & { type: 'shared' }> {
    const outcome = await this.#ask((id) => ({ type: 'share', id, share, ...use })) as ToApp & { type: 'shared' };
    if (outcome.wrong !== undefined) throw new TypeError(outcome.wrong);
    if (outcome.reason !== undefined) throw Object.assign(new Error(`the file cannot be fetched: ${outcome.reason}`), { name: 'FileShareError', reason: outcome.reason });
    return outcome;
  }

  receive(outcome: ToApp & { type: 'produced' | 'filed' | 'shared' }): void {
    this.#waiting.get(outcome.id)?.(outcome);
    this.#waiting.delete(outcome.id);
  }

  #ask(message: (id: number) => FromApp): Promise<ToApp & { type: 'produced' | 'filed' | 'shared' }> {
    const id = ++this.#count;
    return new Promise((resolve) => {
      this.#waiting.set(id, resolve);
      this.#send(message(id));
    });
  }
}
