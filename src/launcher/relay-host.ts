import type { HostQuestion } from '../relay/host-question.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { AppWiring } from './app-wiring.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { HostConnection } from './host-connection.ts';
import type { HostKey } from './host-key.ts';
import type { ListedApp } from './listed-app.ts';
import type { PageFiles } from './page-files.ts';
import type { StateAnswer } from './state-answer.ts';

/**
 * The one computer that the relay sends the requests for data to. This takes them to the app that asks for them with
 * `StateStore`, which is otherwise an app like any other. On every other computer, this only leaves that app out,
 * because the contract allows one instance of it.
 */
export class RelayHost {
  readonly #key: HostKey;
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

  constructor(key: HostKey, connection: HostConnection, runner: AppRunner, files: PageFiles) {
    this.#key = key;
    this.#connection = connection;
    this.#runner = runner;
    this.#files = files;
  }

  /** For the user, or undefined if this computer is not the host. */
  get status(): string | undefined {
    if (!this.#key.exists) return undefined;
    const where = 'This computer is the host of the relay.';
    switch (this.#connection.status) {
      case 'connected': return `${where} It is connected.${this.#target ? '' : ' No app takes the requests for data yet.'}`;
      case 'connecting': return `${where} It is not connected now, so the apps cannot reach their data.`;
      case 'not recognised': return `${where} It is not recognised, because HOST_KEY is not ${this.#key.public()}`;
      case 'replaced': return `${where} Another computer with the same key took over, so this one stopped.`;
    }
  }

  /** The app that takes the requests for data. */
  get #target(): AppProcess | undefined {
    return this.#runner.processes.values().find(({ app }) => app.wiring.stateStore !== undefined);
  }

  /** Takes the list, and returns the apps that this computer runs. */
  choose(apps: readonly ListedApp[]): readonly ListedApp[] {
    if (!this.#key.exists) return apps.filter(({ wiring }) => wiring.stateStore === undefined);
    return this.#apps = apps;
  }

  /** Also without an app for the requests, so that the owner sees whether the connection works. */
  connect(): void {
    if (this.#key.exists) this.#connection.start();
  }

  async answer(question: HostQuestion, body: Uint8Array): Promise<StateAnswer> {
    const { app, name, method, url, headers, identity } = question;
    const fields = await this.#fields(question);
    if (fields === undefined) throw new Error(`the list has no data "${name}" of ${app}`);
    const target = this.#target;
    if (target === undefined) throw new Error('no app takes the requests for data');
    const collected = new CollectedAnswer(this.#sizeLimit);
    const given = method === 'GET' || method === 'HEAD' ? undefined : body;
    await target.handle({ method, url, headers, identity, body: given, state: { app, name, fields } }, collected);
    const answer = collected.answer();
    if (answer === undefined) throw new Error('its answer is not complete, or too large');
    return answer;
  }

  /** From the list and never from the request, so that nobody can make the app accept something else. */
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
