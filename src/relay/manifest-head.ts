/** What the relay keeps about the manifest as a whole. */
export interface ManifestHead {
  /** A random text that stands for this manifest. */
  readonly id: string;
  /** The number of the last change. */
  readonly number: number;
  /** The highest change whose removed file was forgotten. */
  readonly forgotten: number;
  /** The day of the last change, and the number before the first one of that day. */
  readonly day: string;
  readonly start: number;
}
