import type { ListedApp } from './listed-app.ts';

/** An app that is ready to run on this computer. */
export interface InstalledApp extends ListedApp {
  readonly folder: string;
  /** Absolute path of the module that has the Bootstrap class. */
  readonly entry: string;
  /** Absolute path of the module that has the StateStore class. Absent if the package is not the store. */
  readonly storeEntry?: string;
}
