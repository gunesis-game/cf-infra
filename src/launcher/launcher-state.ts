import type { InstalledApp } from './installed-app.ts';

/** What the launcher's own page shows. */
export interface LauncherState {
  /** Of the user who is signed in. */
  readonly email: string;
  /** Whether Google Drive is connected for that user. */
  readonly drive: boolean;
  /** Whether the launcher is getting the apps now. */
  readonly busy: boolean;
  /** Whether a newer launcher is installed, which runs after a restart. */
  readonly outdated: boolean;
  readonly apps: InstalledApp[];
  readonly problems: string[];
}
