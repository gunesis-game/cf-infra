/** The tags of our Access applications. A token for one is refused by the other. */
export interface Audiences {
  /** For the page and the launchers. */
  readonly page: string;
  /** For the addresses of the channels. */
  readonly channels: string;
}
