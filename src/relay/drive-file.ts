/** A file in the user's Google Drive, as Google lists it. */
export interface DriveFile {
  readonly id: string;
  /** In bytes, as text. */
  readonly size?: string;
  /** The version that is read, so that a file changed while it is read in parts does not come back mixed. */
  readonly headRevisionId?: string;
}
