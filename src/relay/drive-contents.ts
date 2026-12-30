/** Contents in the Google Drive of a user, as Google lists them. */
export interface DriveContents {
  readonly id: string;
  readonly createdTime: string;
  readonly appProperties?: Readonly<Record<string, string>>;
  /** In bytes, as text. */
  readonly size?: string;
  /** Google does not promise that it is there. */
  readonly sha256Checksum?: string;
}
