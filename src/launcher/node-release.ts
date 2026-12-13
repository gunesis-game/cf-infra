/** The release of Node.js that the apps run on. */
export interface NodeRelease {
  readonly version: string;
  /** Per system, such as `win-x64`: the hash that nodejs.org publishes of the file that is downloaded. */
  readonly sha256: Readonly<Record<string, string>>;
}
