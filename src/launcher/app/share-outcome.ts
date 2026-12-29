/** What a use of a `FileShare` gave. Without a `wrong` and a `reason`, it worked. */
export interface ShareOutcome {
  /** The text that stands for the offer that was made. */
  readonly offer?: string;
  /** What is wrong with the path or the size that the app gave. */
  readonly wrong?: string;
  /** Why the file cannot be fetched, as the contract says. */
  readonly reason?: 'gone' | 'too-large' | 'full' | 'unavailable';
}
