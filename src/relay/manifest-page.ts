import type { ManifestEntry } from './manifest-entry.ts';

/** What changed in the manifest, for the copy of a launcher. */
export interface ManifestPage {
  /** Stands for this manifest. Another one means that the copy is of no use any more. */
  readonly manifest: string;
  /** The copy has to start again without anything. */
  readonly reset: boolean;
  /** In the order of their changes. */
  readonly entries: readonly ManifestEntry[];
  /** The last change that the copy knows after this. */
  readonly number: number;
  /** Whether to ask again for what comes after that. */
  readonly more: boolean;
}
