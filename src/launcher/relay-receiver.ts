import type { HostQuestion } from '../relay/host-question.ts';
import type { AppProcess } from './app-process.ts';
import type { AppRunner } from './app-runner.ts';
import type { AppWiring } from './app-wiring.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { ListedApp } from './listed-app.ts';
import type { PageFiles } from './page-files.ts';
import type { RelayConnection } from './relay-connection.ts';
import type { StateAnswer } from './state-answer.ts';

/** Takes the requests that the relay sends to an app on this computer. Does nothing as long as no app here takes any. */
export class RelayReceiver {
  readonly #connection: RelayConnection;
  readonly #runner: AppRunner;
  readonly #files: PageFiles;
  /** A little less than the relay accepts, because the headers come on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  readonly #askAgain = 60_000;
  /** All apps on the page, whose list describes the data of each. */
  #apps: readonly ListedApp[] = [];
  #asked = -Infinity;
  #asking: Promise<void> | undefined;

  constructor(connection: RelayConnection, runner: AppRunner, files: PageFiles) {
    this.#connection = connection;
    this.#runner = runner;
    this.#files = files;
  }

  /** Takes all apps on the page, and stays connected to the relay as the host only while one that runs here takes its requests. */
  update(apps: readonly ListedApp[]): void {
    this.#apps = apps;
    if (this.#receiver === undefined) this.#connection.release();
    else this.#connection.hold();
  }

  get #receiver(): AppProcess | undefined {
    return this.#runner.processes.values().find(({ app }) => app.wiring.relayed !== undefined);
  }

  async answer(question: HostQuestion, body: Uint8Array): Promise<StateAnswer> {
    const { app, name, method, url, headers, identity } = question;
    const fields = await this.#fields(question);
    if (fields === undefined) throw new Error(`the list has no data "${name}" of ${app}`);
    const receiver = this.#receiver;
    if (receiver === undefined) throw new Error('no app on this computer takes it');
    const collected = new CollectedAnswer(this.#sizeLimit);
    const given = method === 'GET' || method === 'HEAD' ? undefined : body;
    await receiver.handle({ method, url, headers, identity, body: given, state: { app, name, fields } }, collected);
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
