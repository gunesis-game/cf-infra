import type { HostConnection } from './host-connection.ts';
import type { HostFolder } from './host-folder.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { StoreRunner } from './store-runner.ts';

/** What a computer does if it is the one that has the store. On every other computer, this does nothing. */
export class StoreComputer {
  readonly #folder: HostFolder;
  readonly #runner: StoreRunner;
  readonly #connection: HostConnection;
  #found = false;

  constructor(folder: HostFolder, runner: StoreRunner, connection: HostConnection) {
    this.#folder = folder;
    this.#runner = runner;
    this.#connection = connection;
  }

  /** For the user, or undefined if this computer does not have the store. */
  get status(): string | undefined {
    if (!this.#folder.exists) return undefined;
    const where = `This computer keeps the data of the apps, in ${this.#folder.path}.`;
    switch (this.#connection.status) {
      case 'connected': return `${where} It is connected.${this.#found ? '' : ' No package keeps data yet.'}`;
      case 'connecting': return `${where} It is not connected now, so the apps cannot reach their data.`;
      case 'not recognised': return `${where} It is not recognised, because HOST_KEY is not ${this.#folder.publicKey()}`;
      case 'replaced': return `${where} Another computer with the same key took over, so this one stopped.`;
    }
  }

  /** Takes the package that has the store, if there is one, and the list of apps. */
  use(app: InstalledApp | undefined, apps: ListedApp[]): void {
    if (!this.#folder.exists) return;
    this.#found = app !== undefined;
    this.#runner.use(app, apps);
    // Also without a store, so that the owner sees whether the connection works.
    this.#connection.start();
  }

  stop(): void {
    this.#connection.stop();
    this.#runner.stop();
  }
}
