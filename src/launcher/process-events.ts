/** What the process of an app tells the launcher. */
export interface ProcessEvents {
  /** The process has started, also again. */
  started(): void;
  /** No program of the app runs any more. */
  idle(): void;
  /** The app started a program that its author did not name, so it has to stop, and start again when it is next used. */
  broken(): void;
}
