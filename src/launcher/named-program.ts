/** A program that may run because of an app, or every program in a folder, as the contract package's `wiring` reports it. */
export interface NamedProgram {
  /** Whether it is in a package that the app depends on, or in a folder that the app asks for. */
  readonly from: 'package' | 'folder';
  /** Of the package or the folder. */
  readonly name: string;
  readonly path: string;
}
