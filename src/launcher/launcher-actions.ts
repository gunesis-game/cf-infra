import type { AppProcess } from './app-process.ts';

/** What the local server needs from the launcher. */
export interface LauncherActions {
  readonly busy: boolean;
  readonly problems: string[];
  /** What to say about the connection to the relay, if this computer is its host. */
  readonly host: string | undefined;
  readonly processes: ReadonlyMap<string, AppProcess>;
  /** Gets the apps that the list on the page has now. */
  update(): void;
  stop(): void;
}
