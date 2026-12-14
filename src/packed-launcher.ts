/** The launcher as a package for pnpm. */
export interface PackedLauncher {
  readonly name: string;
  readonly version: string;
  readonly content: Buffer;
}
