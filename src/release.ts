/** One version of a package in the registry. */
export interface Release {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}
