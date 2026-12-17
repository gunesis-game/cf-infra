/** Where an upload of a file in parts goes on. Only sealed, because the address works without the token of Google. */
export interface DriveUpload {
  /** The address that Google gave for this upload. */
  readonly upload: string;
  /** The first byte of the next part. */
  readonly offset: number;
  readonly size: number;
}
