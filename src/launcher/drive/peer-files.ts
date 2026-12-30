import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { MessageAnswer } from '../../relay/message-answer.ts';
import type { ReceivedMessage } from '../../relay/received-message.ts';
import type { LogFile } from '../log-file.ts';
import type { MessageTaker } from '../message-taker.ts';
import type { ContentCache } from './content-cache.ts';
import { CopyProcess } from './copy-process.ts';
import type { DriveRequests } from './drive-requests.ts';

/**
 * Gets contents straight from another launcher over WebRTC, and gives them to others (docs/drive.md). The relay finds
 * who has them, and passes on what the two need to connect.
 */
export class PeerFiles implements MessageTaker {
  /** The relay gives these messages to every launcher, without a subscription. */
  readonly list = [];
  readonly #requests: DriveRequests;
  readonly #cache: ContentCache;
  readonly #project: () => string;
  readonly #stun: string;
  readonly #codeDir: string;
  readonly #log: LogFile;
  /** How many files go in each direction at a time. Each has a process. */
  readonly #limits = { sent: 16, fetched: 4 };
  /** How many launchers to try for one file, and for how long none that did not work, in milliseconds. */
  readonly #tries = 3;
  readonly #avoid = 10 * 60_000;
  /** How long to wait for a launcher that has the contents, and for what it needs to connect. */
  readonly #patience = { who: 2000, offer: 8000 };
  readonly #failed = new Map<string, number>();
  readonly #turns: (() => void)[] = [];
  #sending = 0;
  #fetching = 0;

  /**
   * Takes what returns the folder of the project that has the WebRTC library now, the address of a STUN server or nothing, and the
   * folder with the launcher's own modules.
   */
  constructor(requests: DriveRequests, cache: ContentCache, project: () => string, stun: string, codeDir: string, log: LogFile) {
    this.#requests = requests;
    this.#cache = cache;
    this.#project = project;
    this.#stun = stun;
    this.#codeDir = codeDir;
    this.#log = log;
  }

  refuse(): void {}

  /** Creates the file at `path` with the contents of this one. Returns false if nobody can send them now, and then nothing is there. */
  async fetch(entry: ManifestEntry, path: string): Promise<boolean> {
    if (this.#fetching >= this.#limits.fetched) await new Promise<void>((resolve) => this.#turns.push(resolve));
    else this.#fetching++;
    try {
      const { user, scope, files, path: name, address, size } = entry;
      const file = { shared: user === '', scope, files, path: name, address };
      for (let count = 0; count < this.#tries; count++) {
        for (const [place, at] of this.#failed) if (Date.now() - at > this.#avoid) this.#failed.delete(place);
        const place = (await this.#requests.others({ who: { ...file, not: [...this.#failed.keys()] } }, this.#patience.who))?.place;
        if (typeof place !== 'string') return false;
        if (await this.#copy(file, place, path, size)) return true;
        this.#failed.set(place, Date.now());
      }
      return false;
    } finally {
      const next = this.#turns.shift();
      if (next === undefined) this.#fetching--;
      else next();
    }
  }

  async #copy(file: { address: string }, place: string, path: string, size: number): Promise<boolean> {
    const process = this.#start({ type: 'start', project: this.#project(), stun: this.#stun, path, size, address: file.address });
    try {
      const answer = await this.#requests.others({ offer: { ...file, place, sdp: await process.description } }, this.#patience.offer);
      if (typeof answer?.sdp !== 'string') throw new Error('the other launcher did not answer');
      process.tell({ type: 'remote', sdp: answer.sdp });
      await process.done;
      return true;
    } catch (error) {
      this.#log.line(`a file did not come straight from another launcher: ${(error as Error).message}`);
      await process.stop();
      await rm(path, { force: true });
      return false;
    }
  }

  /** What the relay passes on from another launcher. It has checked that this one may give the contents to that one. */
  async deliver({ channel }: ReceivedMessage, state: string | Uint8Array): Promise<MessageAnswer> {
    if (channel !== this.#requests.channel) throw new Error('not for files');
    const { who, offer, place, sdp } = JSON.parse(String(state));
    const path = await this.#cache.path(who ?? offer);
    // No answer, so that the relay takes the one of somebody else.
    if (path === undefined || this.#sending >= this.#limits.sent) throw new Error('these contents cannot be sent from here');
    const answer = who === undefined ? { sdp: await this.#send(path, offer, sdp) } : { place };
    return { status: 200, headers: [], body: new TextEncoder().encode(JSON.stringify(answer)) };
  }

  /** Returns what the other side needs to connect. The copy then goes on by itself. */
  #send(path: string, address: string, remote: string): Promise<string> {
    this.#sending++;
    const process = this.#start({ type: 'start', project: this.#project(), stun: this.#stun, path, address, remote });
    process.done
      .catch((error: Error) => this.#log.line(`a file was not sent to another launcher: ${error.message}`))
      .finally(() => this.#sending--);
    return process.description;
  }

  #start(start: ConstructorParameters<typeof CopyProcess>[2]): CopyProcess {
    return new CopyProcess(this.#codeDir, join(this.#codeDir, 'launcher/drive/copy/run-copy.mjs'), start);
  }
}
