/** What delivery remembers about the page that users see now. It is kept with the Worker. */
export interface PublishedPage {
  /** Changes when a package or this repository changes. Empty if something failed, so that the next run tries again. */
  readonly input: string;
  /** The version of each app on the page, by the name of its package without the scope. */
  readonly apps: Readonly<Record<string, string>>;
  /** The package of the central app, with its version. Empty if there is none. */
  readonly central: readonly string[];
}
