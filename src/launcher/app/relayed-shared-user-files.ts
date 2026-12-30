import type { Context } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/context.ts';
import type { SharedText } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/shared-text.ts';
import type { SharedUserFile } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/shared-user-file.ts';
import type { SharedUserFiles } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/shared-user-files.ts';
import type { StopContext } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/stop-context.ts';
import type { KnownContexts } from './known-contexts.ts';
import type { MessageSender } from './message-sender.ts';
import type { UserFileRules } from './user-file-rules.ts';

/** The files that belong to everyone on the channel of the app, in one interface of it. The app does not learn where they are. */
export class RelayedSharedUserFiles implements SharedUserFiles {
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

  async read(context: Context | StopContext, path: string): Promise<SharedText | undefined> {
    this.#contexts.state(context);
    const { text, revision } = await this.#sender.files(this.#files, { use: 'read', path: this.#rules.path(path) });
    return text === undefined ? undefined : { text, revision: revision! };
  }

  async write(context: Context | StopContext, path: string, text: string, revision?: string): Promise<string> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'write', path: this.#rules.path(path), text: this.#rules.text(text), revision: this.#rules.revision(revision) })).revision!;
  }

  async fetch(context: Context | StopContext, path: string, target: string, maxBytes: number): Promise<string | undefined> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'fetch', path: this.#rules.path(path), target, maxBytes: this.#rules.bytes(maxBytes) })).revision;
  }

  async save(context: Context | StopContext, path: string, source: string, revision?: string): Promise<string> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'save', path: this.#rules.path(path), source, revision: this.#rules.revision(revision) })).revision!;
  }

  async list(context: Context | StopContext): Promise<readonly SharedUserFile[]> {
    this.#contexts.state(context);
    return (await this.#sender.files(this.#files, { use: 'list' })).files!.map(({ savedAt, ...file }) => ({ ...file, savedAt: new Date(savedAt) }));
  }

  async remove(context: Context | StopContext, path: string, revision: string): Promise<void> {
    this.#contexts.state(context);
    await this.#sender.files(this.#files, { use: 'remove', path: this.#rules.path(path), revision: this.#rules.revision(revision, true) });
  }
}
