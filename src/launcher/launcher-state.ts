import type { InstalledApp } from './installed-app.ts';

/** What the launcher's own page shows. */
export interface LauncherState {
  /** Of the user who is signed in. */
  readonly email: string;
  /** Whether the launcher is getting the apps now. */
  readonly busy: boolean;
  readonly apps: InstalledApp[];
  readonly problems: string[];
  /** What to say about the connection to the relay, if this computer is its host. */
  readonly host: string | undefined;
}
