/** What the contract package says about an app that complies: everything needed to build it. */
export interface CompliantApp {
  /** As the author declared it. Only its path means anything. */
  readonly pathUrl: URL;
  /** Absolute path of the file whose only export is the Bootstrap class. */
  readonly entry: string;
  /** What the constructor of the Bootstrap class takes, in that order. */
  readonly takes: string[];
  /** The names of the interfaces that describe the data that the app needs kept. Empty if it needs none. */
  readonly stateful: string[];
}
