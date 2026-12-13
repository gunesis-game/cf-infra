import type { AppWiring } from './app-wiring.ts';

/** One app in the list on the page. */
export interface ListedApp {
  /** The package name without its scope. Also the first part of the app's host name. */
  readonly name: string;
  /** The whole name of the package. */
  readonly package: string;
  readonly version: string;
  /** Where its packed file is on the page. */
  readonly file: string;
  readonly sha256: string;
  /** The real address of the app, which its `Mount` gets. */
  readonly pathUrl: string;
  readonly wiring: AppWiring;
  /** The key of the only computer that runs the app. Absent if every computer does. */
  readonly computer?: string;
}
