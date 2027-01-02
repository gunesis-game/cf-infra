import type { ListedApp } from './listed-app.ts';

/** An app that is ready to run on this computer. */
export interface InstalledApp extends ListedApp {
  /** The folder of the project that pnpm installed. */
  readonly folder: string;
  /** The real folders of its package and of everything that it depends on, so that it also starts again if only one of those is new. */
  readonly packages: readonly string[];
  /** Absolute path of the module that has the Bootstrap class. */
  readonly entry: string;
  /** Absolute path of each folder that the app asks for, by its name. */
  readonly folders: Readonly<Record<string, string>>;
}
