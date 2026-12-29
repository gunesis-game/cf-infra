import type { ReceivedMessage } from '../relay/received-message.ts';
import type { Subscription } from '../relay/subscription.ts';
import type { AppRunner } from './app-runner.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { ListedApp } from './listed-app.ts';
import type { LogFile } from './log-file.ts';
import type { MessageAnswer } from '../relay/message-answer.ts';
import type { MessageTaker } from './message-taker.ts';
import type { RelayConnection } from './relay-connection.ts';

/** The apps here that are subscribed to their channel, from when a user opens one until the launcher stops or the app is gone. */
export class Subscribers implements MessageTaker {
  readonly #relay: RelayConnection;
  readonly #runner: AppRunner;
  readonly #log: LogFile;
  /** By name. The earlier ones come first, because the second hub of a channel is refused. */
  readonly #apps = new Map<string, ListedApp>();

  constructor(relay: RelayConnection, runner: AppRunner, log: LogFile) {
    this.#relay = relay;
    this.#runner = runner;
    this.#log = log;
  }

  get list(): Subscription[] {
    return [...this.#apps.values()].map(({ package: app, wiring }) => ({ app, ...wiring.channel! }));
  }

  /** The process of this app has started. It starts again after it stopped, and then this may be known already. */
  add(app: ListedApp): void {
    if (app.wiring.channel === undefined || this.#apps.has(app.name)) return;
    // An update can have removed or replaced it while it started.
    if (this.#runner.processes.get(app.name)?.app !== app) return;
    this.#apps.set(app.name, app);
    this.#relay.subscribe(this);
  }

  /** Takes all apps on the page. An app whose new version is on another channel is subscribed when it starts. */
  update(apps: readonly ListedApp[]): void {
    const gone = [...this.#apps.values()].filter(({ name, wiring: { channel } }) => {
      const now = apps.find((app) => app.name === name)?.wiring.channel;
      return now?.kind !== channel!.kind || now.name !== channel!.name;
    });
    for (const { name } of gone) this.#apps.delete(name);
    if (gone.length > 0) this.#relay.subscribe(this);
  }

  /** The relay does not give these packages any messages. They only try again when they start again, so that computers do not take turns. */
  refuse(packages: readonly string[]): void {
    for (const { name, package: app, wiring } of this.#apps.values()) {
      if (!packages.includes(app)) continue;
      this.#apps.delete(name);
      this.#log.line(`${name} gets no messages, because another app is subscribed to the channel "${wiring.channel!.name}", and one of them is a hub`);
    }
  }

  /** Gives the message to every app here that is subscribed to its channel. Returns the first answer. */
  async deliver({ channel, identity, senderApp }: ReceivedMessage, state: string | Uint8Array, sizeLimit: number): Promise<MessageAnswer> {
    const apps = [...this.#apps.values()].filter(({ wiring }) => wiring.channel!.name === channel);
    return Promise.any(apps.map(async ({ name }) => {
      try {
        const collected = new CollectedAnswer(sizeLimit);
        // By its name, because an update can have replaced it.
        const process = this.#runner.processes.get(name)!;
        await process.handle({ method: 'POST', url: process.app.pathUrl, headers: [], body: undefined, identity, message: { senderApp, state } }, collected);
        return collected.answer();
      } catch (error) {
        this.#log.line(`${name} gave no answer to a message: ${(error as Error).message}`);
        throw error;
      }
    }));
  }
}
