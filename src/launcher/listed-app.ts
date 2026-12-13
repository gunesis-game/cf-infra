import type { ListedData } from './listed-data.ts';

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
  /** What the constructor of its Bootstrap class takes, in that order. */
  readonly takes: string[];
  readonly data: readonly ListedData[];
  /** What the constructor of its StateStore class takes. Absent if the package is not the store. */
  readonly storeTakes?: string[];
}
