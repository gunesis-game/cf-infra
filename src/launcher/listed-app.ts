/** One app in the list on the page. */
export interface ListedApp {
  /** The package name without its scope. Also the first part of the app's host name. */
  readonly name: string;
  readonly version: string;
  /** Where its packed file is on the page. */
  readonly file: string;
  readonly sha256: string;
  /** The real address of the app, which its `Mount` gets. */
  readonly pathUrl: string;
  /** What the constructor of its Bootstrap class takes, in that order. */
  readonly takes: string[];
}
