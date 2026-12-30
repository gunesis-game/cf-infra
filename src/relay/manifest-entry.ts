import type { ManifestKey } from './manifest-key.ts';

/** A file in the manifest of Drive. Every launcher has all of them, so nothing secret belongs here. */
export interface ManifestEntry extends ManifestKey {
  /** The SHA-256 of the contents, as hexadecimal digits. Empty if the file was removed. */
  readonly address: string;
  readonly size: number;
  /** The number of the change that made it so. Changes are counted for the whole manifest. */
  readonly change: number;
  /** The user who saved it last. Their Google Drive has the contents. */
  readonly keeper: string;
  /** The email address of the keeper, only for a shared file, because the contract tells apps who saved it. */
  readonly email: string;
  /** When it was saved or removed, in milliseconds. */
  readonly at: number;
}
