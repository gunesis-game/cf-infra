import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';
import type { UserFile } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/user-file.ts';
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

  async read(context: Context | StopContext, path: string): Promise<string | undefined> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'read', path: this.#rules.path(path) })).text;
  }

  async write(context: Context | StopContext, path: string, text: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, { use: 'write', path: this.#rules.path(path), text: this.#rules.text(text) });
  }

  async fetch(context: Context | StopContext, path: string, target: string, maxBytes: number): Promise<boolean> {
    this.#contexts.state(context);
    const { revision } = await this.#sender.files(this.#files, { use: 'fetch', path: this.#rules.path(path), target, maxBytes: this.#rules.bytes(maxBytes) });
    return revision !== undefined;
  }

  async save(context: Context | StopContext, path: string, source: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, { use: 'save', path: this.#rules.path(path), source });
  }

  async list(context: Context | StopContext): Promise<readonly UserFile[]> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'list' })).files!.map(({ path, size }) => ({ path, size }));
  }

  async remove(context: Context | StopContext, path: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, { use: 'remove', path: this.#rules.path(path) });
  }
}
