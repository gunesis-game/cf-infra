import type { AppProcess } from './app-process.ts';

/** What the local server needs from the launcher. */
export interface LauncherActions {
  readonly busy: boolean;
  readonly problems: string[];
  readonly processes: ReadonlyMap<string, AppProcess>;
  /** Gets the apps that the list on the page has now. */
  update(): void;
  stop(): void;
}
