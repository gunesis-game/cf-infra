import type { ReceivedQuestion } from '../relay/received-question.ts';
import type { AppRunner } from './app-runner.ts';
import type { AppWiring } from './app-wiring.ts';
import { CollectedAnswer } from './collected-answer.ts';
import type { ListedApp } from './listed-app.ts';
import type { PageFiles } from './page-files.ts';
import type { RelayConnection } from './relay-connection.ts';
import type { StateAnswer } from './state-answer.ts';

/** Answers the questions that come from the relay, with the app that said that it does. */
export class QuestionAnswerer {
  readonly #relay: RelayConnection;
  readonly #runner: AppRunner;
  readonly #files: PageFiles;
  readonly #askAgain = 60_000;
  /** All apps on the page, whose list describes the data of each. */
  #apps: readonly ListedApp[] = [];
  /** The name of the app that answers. Undefined as long as no app said so. */
  #name: string | undefined;
  #asked = -Infinity;
  #asking: Promise<void> | undefined;

  constructor(relay: RelayConnection, runner: AppRunner, files: PageFiles) {
    this.#relay = relay;
    this.#runner = runner;
    this.#files = files;
  }

  /** An app that runs says that it answers. */
  use(name: string): void {
    this.#name = name;
    this.#relay.answerWith(this);
  }

  /** Takes all apps on the page. */
  update(apps: readonly ListedApp[]): void {
    this.#apps = apps;
    if (this.#name === undefined || apps.some(({ name }) => name === this.#name)) return;
    this.#name = undefined;
    this.#relay.answerWith(undefined);
  }

  async answer(question: ReceivedQuestion, body: Uint8Array, sizeLimit: number): Promise<StateAnswer> {
    const { app, name, method, url, headers, identity } = question;
    const fields = await this.#fields(question);
    if (fields === undefined) throw new Error(`the list has no data "${name}" of ${app}`);
    // By its name, because an update can have replaced it.
    const taker = this.#runner.processes.get(this.#name!);
    if (taker === undefined) throw new Error('the app has gone');
    const collected = new CollectedAnswer(sizeLimit);
    const given = method === 'GET' || method === 'HEAD' ? undefined : body;
    await taker.handle({ method, url, headers, identity, body: given, state: { app, name, fields } }, collected);
    const answer = collected.answer();
    if (answer === undefined) throw new Error('its answer is not complete, or too large');
    return answer;
  }

  /** From the list and never from the question, so that nobody can make the app accept something else. */
  async #fields({ app, version, name }: ReceivedQuestion): Promise<AppWiring['stateful'][number]['fields'] | undefined> {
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
