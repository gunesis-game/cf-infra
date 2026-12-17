/** What a use of the files of the user gave. With a `reason`, the files are not available, as the contract says. */
export interface FilesOutcome {
  /** What `read` found. Undefined if there is no such file. */
  readonly text?: string;
  /** What `list` found. */
  readonly names?: readonly string[];
  readonly reason?: 'not-allowed' | 'full' | 'unavailable';
}
