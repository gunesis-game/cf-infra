import type { Bootstrap } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/bootstrap.ts';
import type { InstalledApp } from '../installed-app.ts';
import { AppRequests } from './app-requests.ts';
import { DeployedMount } from './deployed-mount.ts';
import type { FromApp } from './from-app.ts';
import { KnownContexts } from './known-contexts.ts';
import { MessageSender } from './message-sender.ts';
import { RelayedConsumer } from './relayed-consumer.ts';
import { RelayedFileShare } from './relayed-file-share.ts';
import { RelayedProducer } from './relayed-producer.ts';
import { RelayedUserFiles } from './relayed-user-files.ts';
import type { ToApp } from './to-app.ts';
import { UserFileRules } from './user-file-rules.ts';

/** Connects the class of an app to the launcher: gives its constructor what it takes, and brings it the messages. */
export class AppStarter {
  readonly #app: InstalledApp;
  readonly #contexts = new KnownContexts();
  readonly #sender: MessageSender;
  readonly #requests: AppRequests;
  readonly #rules = new UserFileRules();

  constructor(app: InstalledApp, App: new (...values: unknown[]) => Bootstrap, send: (message: FromApp) => void) {
    this.#app = app;
    this.#sender = new MessageSender(send);
    this.#requests = new AppRequests(() => new App(...app.wiring.takes.map((name) => this.#value(name))), this.#contexts, send);
  }

  receive(message: ToApp): void {
    if (message.type === 'produced' || message.type === 'filed' || message.type === 'shared') this.#sender.receive(message);
    else void this.#requests.receive(message);
  }

  /** The contract makes sure that no two of these have the same name. */
  #value(name: string): unknown {
    const { pathUrl, folders, wiring } = this.#app;
    if (name === 'Mount') return new DeployedMount(pathUrl);
    if (name === wiring.consumer) return new RelayedConsumer(this.#contexts);
    if (wiring.userFiles.includes(name)) return new RelayedUserFiles(name, this.#sender, this.#contexts, this.#rules);
    if (wiring.fileShares.includes(name)) return new RelayedFileShare(name, this.#sender, this.#contexts);
    // The app starts the programs itself.
    if (name === wiring.childProcesses?.name) return Object.freeze({});
    const producer = wiring.producers.find((one) => one.name === name);
    return producer ? new RelayedProducer(producer.channel, this.#sender, this.#contexts) : Object.freeze({ path: folders[name] });
  }
}
