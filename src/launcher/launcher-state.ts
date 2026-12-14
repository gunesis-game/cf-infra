import type { InstalledApp } from './installed-app.ts';
import type { Program } from './program.ts';

/** What the launcher's own page shows. */
export interface LauncherState {
  /** Of the user who is signed in. */
  readonly email: string;
  /** Whether the launcher is getting the apps now. */
  readonly busy: boolean;
  /** Whether a newer launcher is installed, which runs after a restart. */
  readonly outdated: boolean;
  readonly apps: InstalledApp[];
  readonly problems: string[];
  /** The programs that have a key. */
  readonly programs: Program[];
}
