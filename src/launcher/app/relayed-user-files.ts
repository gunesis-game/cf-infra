import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';
import type { UserFiles } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/user-files.ts';
import type { KnownContexts } from './known-contexts.ts';
import type { MessageSender } from './message-sender.ts';
import type { UserFileRules } from './user-file-rules.ts';

/**
 * The files of the user in one interface of the app. The launcher keeps them for the user who is signed in on this
 * computer, never for the sender of a message, and the app does not learn where.
 */
export class RelayedUserFiles implements UserFiles {
  readonly #files: string;
  readonly #sender: MessageSender;
  readonly #contexts: KnownContexts;
  readonly #rules: UserFileRules;

  constructor(files: string, sender: MessageSender, contexts: KnownContexts, rules: UserFileRules) {
    this.#files = files;
    this.#sender = sender;
    this.#contexts = contexts;
    this.#rules = rules;
  }

  async read(context: Context | StopContext, name: string): Promise<string | undefined> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, 'read', this.#rules.name(name))).text;
  }

  async write(context: Context | StopContext, name: string, text: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, 'write', this.#rules.name(name), this.#rules.text(text));
  }

  async list(context: Context | StopContext): Promise<readonly string[]> {
    this.#contexts.state(context);
    return [...(await this.#sender.files(this.#files, 'list')).names ?? []];
  }

  async remove(context: Context | StopContext, name: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, 'remove', this.#rules.name(name));
  }
}
