/** The ES modules of an app in one file. */
export interface PackedModules {
  /** The name of the module that has the Bootstrap class. */
  readonly entry: string;
  /** The name of the module that has the StateStore class. Absent if the package is not the store. */
  readonly storeEntry?: string;
  /** The code of each module, by its path. Every import is relative, or built into Node.js. */
  readonly modules: Readonly<Record<string, string>>;
}
