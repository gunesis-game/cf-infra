import type { AppProcess } from './app-process.ts';

/** What the local server needs from the launcher. */
export interface LauncherActions {
  readonly busy: boolean;
  readonly problems: string[];
  /** Whether a newer launcher is installed, which runs after a restart. */
  readonly outdated: boolean;
  readonly processes: ReadonlyMap<string, AppProcess>;
  /** Gets the apps that the list on the page has now. */
  update(): void;
  /** Stops the apps, and starts the newer launcher. */
  restart(): void;
  stop(): void;
}
