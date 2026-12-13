import type { ListedData } from './launcher/listed-data.ts';

/** What the contract package says about an app that complies: everything needed to build it. */
export interface CompliantApp {
  /** As the author declared it. Only its path means anything. */
  readonly pathUrl: URL;
  /** Absolute path of the file whose only export is the Bootstrap class. */
  readonly entry: string;
  /** What the constructor of the Bootstrap class takes, in that order. */
  readonly takes: string[];
  /** The data that the app needs kept. Empty if it needs none. */
  readonly stateful: ListedData[];
  /** The file whose only export is the class that keeps the data of all apps, and what its constructor takes. Undefined if this package is not the state store. */
  readonly stateStore: { readonly entry: string; readonly takes: string[] } | undefined;
}
