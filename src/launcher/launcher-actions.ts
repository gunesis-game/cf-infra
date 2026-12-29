import type { AppProcess } from './app-process.ts';
import type { InstalledApp } from './installed-app.ts';

/** What the local server needs from the launcher. */
export interface LauncherActions {
  readonly busy: boolean;
  readonly problems: string[];
  /** Whether a newer launcher is installed, which runs after a restart. */
  readonly outdated: boolean;
  readonly processes: ReadonlyMap<string, AppProcess>;
  /** The newer versions that wait until a program of the earlier one has ended, by the name of the app. Undefined for an app that is only removed then. */
  readonly waiting: ReadonlyMap<string, InstalledApp | undefined>;
  /** Gets the apps that the list on the page has now. */
  update(): void;
  /** Stops the apps, and starts the newer launcher. */
  restart(): void;
  stop(): void;
}
