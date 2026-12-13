/** What is decided when the launcher is built, and is the same on every computer. */
export interface Settings {
  /** The origin of the page, which is also where users sign in. */
  readonly page: string;
  /** The port of every app on the user's computer. */
  readonly port: number;
}
