/** Contents that are in the Google Drive of a user. */
export interface StoredContents {
  readonly address: string;
  readonly size: number;
  /** The identifier of the file at Google. */
  readonly id: string;
}
