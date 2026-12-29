/** Where programs of an app are, or the ones that Windows starts by itself. */
export interface ProgramPlace {
  /** The full path of the package or folder. */
  readonly dir: string;
  /** Relative to it, as the contract package's `wiring` reports it. If it is empty or ends with a slash, it is every program there and below. */
  readonly path: string;
}
