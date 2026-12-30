/** Which file it is, in the manifest of Drive (docs/drive.md). */
export interface ManifestKey {
  /** Whose private file it is. Empty for a shared one, which belongs to nobody. */
  readonly user: string;
  /** The package of the app of a private file, or the name of the channel of a shared one. */
  readonly scope: string;
  /** The name of the interface that the author declared. */
  readonly files: string;
  readonly path: string;
}
