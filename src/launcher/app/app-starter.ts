import type { Bootstrap } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/bootstrap.ts';
import type { InstalledApp } from '../installed-app.ts';
import { AppRequests } from './app-requests.ts';
import { DeployedMount } from './deployed-mount.ts';
import type { FromApp } from './from-app.ts';
import { KnownContexts } from './known-contexts.ts';
import { RelayedHydration } from './relayed-hydration.ts';
import { RelayedRequests } from './relayed-requests.ts';
import { RelayedState } from './relayed-state.ts';
import { StateRequests } from './state-requests.ts';
import type { ToApp } from './to-app.ts';

/** Connects the class of an app to the launcher: gives its constructor what it takes, and brings it the messages. */
export class AppStarter {
  readonly #app: InstalledApp;
  readonly #send: (message: FromApp) => void;
  readonly #contexts = new KnownContexts();
  readonly #questions: StateRequests;
  readonly #requests: AppRequests;

  constructor(app: InstalledApp, App: new (...values: unknown[]) => Bootstrap, send: (message: FromApp) => void) {
    this.#app = app;
    this.#send = send;
    this.#questions = new StateRequests(send);
    this.#requests = new AppRequests(() => new App(...app.wiring.takes.map((name) => this.#value(name))), this.#contexts, send);
  }

  receive(message: ToApp): void {
    if (message.type === 'told') this.#questions.receive(message);
    else void this.#requests.receive(message);
  }

  /** The contract makes sure that no two of these have the same name. */
  #value(name: string): unknown {
    const { pathUrl, folders, wiring } = this.#app;
    if (name === 'Mount') return new DeployedMount(pathUrl);
    if (name === wiring.relayed) {
      // Only the app itself says this, and only when it runs.
      this.#send({ type: 'answers' });
      return new RelayedRequests(folders, this.#contexts);
    }
    const back = wiring.hydration.find((one) => one.name === name);
    return back ? new RelayedHydration(back.stateful, this.#questions, this.#contexts) : new RelayedState(name, this.#questions);
  }
}
