import type { HostQuestion } from '../relay/host-question.ts';
import type { AppProcess } from './app-process.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ListedApp } from './listed-app.ts';
import type { ListedData } from './listed-data.ts';
import type { StateAnswer } from './state-answer.ts';

/** Runs the store, in one process at a time, because two would write to the same files. */
export class StoreRunner {
  readonly #create: (app: InstalledApp) => AppProcess;
  readonly #list: () => Promise<ListedApp[]>;
  /** A little less than the relay accepts, because the headers come on top. */
  readonly #sizeLimit = 15 * 1024 * 1024;
  readonly #askAgain = 60_000;
  #apps: ListedApp[] = [];
  #asked = -Infinity;
  #asking: Promise<void> | undefined;
  #app: InstalledApp | undefined;
  #running: AppProcess | undefined;
  #process: Promise<AppProcess | undefined> = Promise.resolve(undefined);

  /** Takes what makes the process of the store, and what reads the list of apps on the page. */
  constructor(create: (app: InstalledApp) => AppProcess, list: () => Promise<ListedApp[]>) {
    this.#create = create;
    this.#list = list;
  }

  /** Takes the package that has the store, and the list, which describes the data of every app. */
  use(app: InstalledApp | undefined, apps: ListedApp[]): void {
    this.#apps = apps;
    if (app?.folder === this.#app?.folder) return;
    this.#app = app;
    const earlier = this.#process;
    this.#process = (async () => {
      // The new version starts only after the old one has ended.
      await (await earlier)?.retire();
      return this.#running = app && this.#create(app);
    })();
  }

  stop(): void {
    this.#running?.stop();
  }

  async answer(question: HostQuestion, body: Uint8Array): Promise<StateAnswer> {
    const { app, name, method, url, headers, identity } = question;
    const fields = await this.#fields(question);
    if (fields === undefined) throw new Error(`the list has no data "${name}" of ${app}`);
    let process: AppProcess | undefined;
    // It can be replaced while this waits for it.
    for (let wanted; wanted !== this.#process;) {
      wanted = this.#process;
      process = await wanted;
    }
    if (process === undefined) throw new Error('there is no store');
    const collected = new CollectedAnswer(this.#sizeLimit);
    const given = method === 'GET' || method === 'HEAD' ? undefined : body;
    await process.handle({ method, url, headers, identity, body: given, state: { app, name, fields } }, collected);
    const answer = collected.answer();
    if (answer === undefined) throw new Error('its answer is not complete, or too large');
    return answer;
  }

  /** From the list and never from the request, so that nobody can make the store accept something else. */
  async #fields({ app, version, name }: HostQuestion): Promise<ListedData['fields'] | undefined> {
    const find = (): ListedApp | undefined => this.#apps.find((listed) => listed.package === app);
    // The user can have a newer version than this computer knows.
    if (find()?.version !== version && Date.now() - this.#asked > this.#askAgain) {
      this.#asked = Date.now();
      this.#asking = this.#list().then((apps) => void (this.#apps = apps), () => {}).finally(() => this.#asking = undefined);
    }
    await this.#asking;
    return find()?.data.find((data) => data.name === name)?.fields;
  }
}
