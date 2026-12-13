/** The version of a package that the registry currently calls "latest". */
export interface Release {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}
