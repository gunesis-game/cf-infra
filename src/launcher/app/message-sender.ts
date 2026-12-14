import type { FromApp } from './from-app.ts';
import type { ToApp } from './to-app.ts';

/** Hands the messages of the app over to the launcher, which has the connection, and waits for the answers. */
export class MessageSender {
  readonly #send: (message: FromApp) => void;
  readonly #waiting = new Map<number, (outcome: ToApp & { type: 'produced' }) => void>();
  readonly #withoutBody = [204, 205, 304];
  #count = 0;

  constructor(send: (message: FromApp) => void) {
    this.#send = send;
  }

  /** Does not say who the user is, because the relay does. Returns undefined if nobody is subscribed. */
  async send(channel: string, state: string | Uint8Array): Promise<Response | undefined> {
    const id = ++this.#count;
    const { answer, error } = await new Promise<ToApp & { type: 'produced' }>((resolve) => {
      this.#waiting.set(id, resolve);
      this.#send({ type: 'produce', id, channel, state });
    });
    if (error !== undefined) throw new Error(`the channel "${channel}" gave no answer: ${error}`);
    if (answer === undefined) return undefined;
    const { status, headers, body } = answer;
    return new Response(this.#withoutBody.includes(status) ? null : body as Uint8Array<ArrayBuffer>, { status, headers });
  }

  receive(outcome: ToApp & { type: 'produced' }): void {
    this.#waiting.get(outcome.id)?.(outcome);
    this.#waiting.delete(outcome.id);
  }
}
