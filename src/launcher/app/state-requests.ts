import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { FromApp } from './from-app.ts';
import type { ToApp } from './to-app.ts';

/** Hands the requests for data over to the launcher, which has the connection, and waits for the answers. */
export class StateRequests {
  readonly #send: (message: FromApp) => void;
  readonly #waiting = new Map<number, (answer: ToApp & { type: 'told' }) => void>();
  readonly #withoutBody = [204, 205, 304];
  #count = 0;

  constructor(send: (message: FromApp) => void) {
    this.#send = send;
  }

  /** Does not use `context.identity`, because the relay says who the user is. */
  async ask(name: string, { request }: Context): Promise<Response> {
    const body = new Uint8Array(await request.arrayBuffer());
    const id = ++this.#count;
    const answer = await new Promise<ToApp & { type: 'told' }>((resolve) => {
      this.#waiting.set(id, resolve);
      this.#send({ type: 'ask', id, name, method: request.method, url: request.url, headers: [...request.headers], body });
    });
    const { status, headers } = answer;
    return new Response(this.#withoutBody.includes(status) ? null : answer.body as Uint8Array<ArrayBuffer>, { status, headers });
  }

  receive(answer: ToApp & { type: 'told' }): void {
    this.#waiting.get(answer.id)?.(answer);
    this.#waiting.delete(answer.id);
  }
}
