import { join } from 'node:path';
import type { MessageAnswer } from '../relay/message-answer.ts';
import type { ReceivedMessage } from '../relay/received-message.ts';
import type { Subscription } from '../relay/subscription.ts';
import { CopyProcess } from './copy-process.ts';
import type { FileOffers } from './file-offers.ts';
import type { LogFile } from './log-file.ts';
import type { MessageTaker } from './message-taker.ts';
import type { RelayConnection } from './relay-connection.ts';
import { ShareFailure } from './share-failure.ts';

/**
 * Copies offered files straight from one computer to another, over WebRTC (docs/file-share.md). The relay only passes
 * on one message and its answer, on a channel that this launcher has while something is offered here.
 */
export class RemoteFiles implements MessageTaker {
  readonly #relay: RelayConnection;
  readonly #offers: FileOffers;
  readonly #stun: string;
  readonly #codeDir: string;
  readonly #log: LogFile;
  /** How long the channel stays after an offer, so that an app that offers and withdraws all the time sends no more messages. */
  readonly #stay = 5 * 60 * 1000;
  /** How many files go in each direction at a time. Each has a process. */
  readonly #limits = { sent: 16, fetched: 4 };
  /** What the other side can need at most, in characters. */
  readonly #sdpLimit = 20_000;
  readonly #turns: (() => void)[] = [];
  #until = -Infinity;
  #sending = 0;
  #fetching = 0;

  /** Takes the address of a STUN server, or nothing, and the folder with the launcher's own modules. */
  constructor(relay: RelayConnection, offers: FileOffers, stun: string, codeDir: string, log: LogFile) {
    this.#relay = relay;
    this.#offers = offers;
    this.#stun = stun;
    this.#codeDir = codeDir;
    this.#log = log;
  }

  get list(): Subscription[] {
    return this.#offers.size > 0 || Date.now() < this.#until ? [{ app: 'cf-infra', kind: 'hub', name: this.#offers.place }] : [];
  }

  /** Something was offered here. */
  offered(): void {
    const known = Date.now() < this.#until;
    this.#until = Date.now() + this.#stay;
    if (!known) this.#relay.subscribe(this);
  }

  /** Only when the apps here have too many channels. It is tried again, and until then others cannot fetch. */
  refuse(): void {}

  /** Another launcher wants a file. The answer has what it needs to connect. */
  async deliver({ channel }: ReceivedMessage, state: string | Uint8Array): Promise<MessageAnswer> {
    if (channel !== this.#offers.place) throw new Error('not the channel for files');
    const answer = (status: number, sdp = ''): MessageAnswer => ({ status, headers: [], body: new TextEncoder().encode(sdp) });
    try {
      const { offer: text, sdp } = JSON.parse(String(state));
      if (typeof text !== 'string' || typeof sdp !== 'string' || sdp.length > this.#sdpLimit) return answer(400);
      return answer(200, await this.#send(text, sdp));
    } catch (error) {
      this.#log.line(`a file was not sent to another computer: ${(error as Error).message}`);
      return answer(error instanceof ShareFailure && error.reason === 'gone' ? 404 : 503);
    }
  }

  /** Creates the file at `path`. After an error, a part of it can be there. */
  async fetch(text: string, project: string, path: string, maxBytes: number, stopped: AbortSignal): Promise<void> {
    if (this.#fetching >= this.#limits.fetched) await new Promise<void>((resolve) => this.#turns.push(resolve));
    else this.#fetching++;
    let process: CopyProcess | undefined;
    const stop = async (): Promise<void> => process?.stop();
    try {
      if (stopped.aborted) throw new Error('the app that fetches the file has stopped');
      process = this.#copy({ type: 'start', project, stun: this.#stun, path, maxBytes });
      stopped.addEventListener('abort', stop, { once: true });
      const state = JSON.stringify({ offer: text, sdp: await process.description });
      const answer = await this.#relay.send(text.slice(0, text.indexOf('.')), 'cf-infra', state);
      if (answer === undefined || answer.status === 404) throw new ShareFailure('gone', 'nobody offers this file now');
      if (answer.status !== 200) throw new Error('the other computer cannot send the file');
      process.tell({ type: 'remote', sdp: new TextDecoder().decode(answer.body) });
      await process.done;
    } catch (error) {
      await stop();
      throw error;
    } finally {
      stopped.removeEventListener('abort', stop);
      const next = this.#turns.shift();
      if (next === undefined) this.#fetching--;
      else next();
    }
  }

  /** Returns what the other side needs to connect. The copy then goes on by itself. */
  async #send(text: string, remote: string): Promise<string> {
    const offer = this.#offers.get(text);
    if (offer === undefined) throw new Error('not an offer of this launcher');
    const path = await offer.folders.file(offer.path);
    if (path === undefined) throw new ShareFailure('gone', 'the offered file is not there any more');
    if (this.#sending >= this.#limits.sent) throw new Error('too many files are being sent');
    this.#sending++;
    const process = this.#copy({ type: 'start', project: offer.project, stun: this.#stun, path, remote });
    const end = (): void => {
      process.tell({ type: 'end' });
      // It tells the other side first.
      setTimeout(() => process.stop(), 5000).unref();
    };
    offer.ended.addEventListener('abort', end, { once: true });
    process.done
      .catch((error: Error) => this.#log.line(`a file was not sent to another computer: ${error.message}`))
      .finally(() => {
        this.#sending--;
        offer.ended.removeEventListener('abort', end);
      });
    if (offer.ended.aborted) end();
    return process.description;
  }

  #copy(start: ConstructorParameters<typeof CopyProcess>[2]): CopyProcess {
    return new CopyProcess(this.#codeDir, join(this.#codeDir, 'launcher/copy/run-copy.mjs'), start);
  }
}
