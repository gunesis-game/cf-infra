/** A program of the user that may use an app. */
export interface Program {
  /** What the user calls it. */
  readonly name: string;
  readonly app: string;
}
