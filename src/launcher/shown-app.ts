/** An app in the list on the launcher's own page. */
export interface ShownApp {
  readonly name: string;
  readonly version: string;
  /** Whether a program that it started is running. */
  readonly busy: boolean;
  /** What happens to the app once that has ended, if anything. */
  readonly waits?: 'update' | 'removal';
}
