import type { InstalledApp } from './installed-app.ts';

/** What the launcher's own page shows. */
export interface LauncherState {
  /** Undefined if nobody is signed in. */
  readonly email: string | undefined;
  /** Whether the launcher is getting the apps now. */
  readonly busy: boolean;
  readonly apps: InstalledApp[];
  readonly problems: string[];
  /** What to say about the data of the apps, if this computer keeps it. */
  readonly store: string | undefined;
}
