import type { Bootstrap } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/bootstrap.ts';
import type { FromApp } from './from-app.ts';
import type { KnownContexts } from './known-contexts.ts';
import { RequestLogger } from './request-logger.ts';
import type { ToApp } from './to-app.ts';

/** The contract's side of the launcher, in the process of one app: turns a message into a call to its class. */
export class AppRequests {
  readonly #create: () => Bootstrap;
  readonly #contexts: KnownContexts;
  readonly #send: (message: FromApp) => void;
  readonly #cancels = new Map<number, AbortController>();
  readonly #waiting = new Map<number, () => void>();
  #app: Bootstrap | undefined;

  constructor(create: () => Bootstrap, contexts: KnownContexts, send: (message: FromApp) => void) {
    this.#create = create;
    this.#contexts = contexts;
    this.#send = send;
  }

  async receive(message: ToApp): Promise<void> {
    if (message.type === 'request') return this.#request(message);
    if (message.type === 'cancel') this.#cancels.get(message.id)?.abort();
    this.#waiting.get(message.id)?.();
  }

  async #request({ id, method, url, headers, body, identity, message }: ToApp & { type: 'request' }): Promise<void> {
    const cancel = new AbortController();
    this.#cancels.set(id, cancel);
    const logger = new RequestLogger();
    const fail = (error: unknown): void => void logger.error.enqueue(error instanceof Error ? error : new Error(String(error)));
    let response: Response | undefined;
    try {
      const request = new Request(url, { method, headers, body, signal: cancel.signal });
      // Created on the first request, so that a failing constructor is logged.
      this.#app ??= this.#create();
      const context = { request, identity: Object.freeze({ ...identity }), senderApp: message?.senderApp, logger };
      this.#contexts.add(context, message?.state);
      response = await this.#app.handle(context);
      if (!(response instanceof Response)) throw new TypeError('handle() did not return a Response');
      if (response.bodyUsed) throw new TypeError('the body of the Response was already read');
    } catch (error) {
      fail(error);
      // An error is no answer to a message, and another subscriber can have one.
      if (message === undefined) response = new Response('Internal Server Error', { status: 500 });
    }
    try {
      if (response === undefined) this.#send({ type: 'broken', id });
      else await this.#answer(id, response, cancel.signal);
    } catch (error) {
      if (!cancel.signal.aborted) fail(error);
      this.#send({ type: 'broken', id });
    } finally {
      this.#cancels.delete(id);
      this.#waiting.delete(id);
    }
  }

  async #answer(id: number, response: Response, cancelled: AbortSignal): Promise<void> {
    this.#send({ type: 'head', id, status: response.status, headers: [...response.headers] });
    const reader = response.body?.getReader();
    cancelled.addEventListener('abort', () => void reader?.cancel().catch(() => {}));
    if (cancelled.aborted) await reader?.cancel();
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
      if (part.value.length === 0) continue;
      const taken = new Promise<void>((resolve) => this.#waiting.set(id, resolve));
      this.#send({ type: 'part', id, data: part.value });
      await taken;
    }
    this.#send({ type: 'end', id });
  }
}
