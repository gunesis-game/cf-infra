import type { HostQuestion } from '../relay/host-question.ts';
import type { AppRunner } from './app-runner.ts';
import type { AppWiring } from './app-wiring.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { HostConnection } from './host-connection.ts';
import type { HostFolder } from './host-folder.ts';
import type { ListedApp } from './listed-app.ts';
import type { PageFiles } from './page-files.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * What a computer does if it is the one that has the store: it takes the requests for data from the relay to that app.
 * On every other computer, this only leaves the store out.
 */
export class StoreComputer {
  readonly #folder: HostFolder;
  readonly #connection: HostConnection;
  readonly #runner: AppRunner;
  readonly #files: PageFiles;
  /** A little less than the relay accepts, because the headers come on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  readonly #askAgain = 60_000;
  /** All apps on the page, whose list describes the data of each. */
  #apps: readonly ListedApp[] = [];
  #asked = -Infinity;
  #asking: Promise<void> | undefined;

  constructor(folder: HostFolder, connection: HostConnection, runner: AppRunner, files: PageFiles) {
    this.#folder = folder;
    this.#connection = connection;
    this.#runner = runner;
    this.#files = files;
  }

  /** For the user, or undefined if this computer does not have the store. */
  get status(): string | undefined {
    if (!this.#folder.exists) return undefined;
    const where = `This computer keeps the data of the apps, in ${this.#folder.path}.`;
    switch (this.#connection.status) {
      case 'connected': return `${where} It is connected.${this.#runner.store ? '' : ' No package keeps data yet.'}`;
      case 'connecting': return `${where} It is not connected now, so the apps cannot reach their data.`;
      case 'not recognised': return `${where} It is not recognised, because HOST_KEY is not ${this.#folder.publicKey()}`;
      case 'replaced': return `${where} Another computer with the same key took over, so this one stopped.`;
    }
  }

  /** Takes the list, and returns the apps that this computer runs. Only one computer may run the store. */
  choose(apps: readonly ListedApp[]): readonly ListedApp[] {
    if (!this.#folder.exists) return apps.filter(({ wiring }) => wiring.stateStore === undefined);
    return this.#apps = apps;
  }

  /** The folders that the app needs. Only the store has any. */
  folders({ wiring }: ListedApp): Record<string, string> {
    return wiring.stateStore === undefined ? {} : this.#folder.folders(wiring.stateStore.needs.map(({ name }) => name));
  }

  /** Also without a store, so that the owner sees whether the connection works. */
  connect(): void {
    if (this.#folder.exists) this.#connection.start();
  }

  async answer(question: HostQuestion, body: Uint8Array): Promise<StateAnswer> {
    const { app, name, method, url, headers, identity } = question;
    const fields = await this.#fields(question);
    if (fields === undefined) throw new Error(`the list has no data "${name}" of ${app}`);
    const { store } = this.#runner;
    if (store === undefined) throw new Error('there is no store');
    const collected = new CollectedAnswer(this.#sizeLimit);
    const given = method === 'GET' || method === 'HEAD' ? undefined : body;
    await store.handle({ method, url, headers, identity, body: given, state: { app, name, fields } }, collected);
    const answer = collected.answer();
    if (answer === undefined) throw new Error('its answer is not complete, or too large');
    return answer;
  }

  /** From the list and never from the request, so that nobody can make the store accept something else. */
  async #fields({ app, version, name }: HostQuestion): Promise<AppWiring['stateful'][number]['fields'] | undefined> {
    const find = (): ListedApp | undefined => this.#apps.find((listed) => listed.package === app);
    // The user can have a newer version than this computer knows.
    if (find()?.version !== version && Date.now() - this.#asked > this.#askAgain) {
      this.#asked = Date.now();
      this.#asking = this.#files.list().then(({ apps }) => void (this.#apps = apps), () => {}).finally(() => this.#asking = undefined);
    }
    await this.#asking;
    return find()?.wiring.stateful.find((data) => data.name === name)?.fields;
  }
}
