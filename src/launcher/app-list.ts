import type { ListedApp } from './listed-app.ts';

/** The list on the page: what a computer needs to run the apps. */
export interface AppList {
  /** The files of the project that pnpm installs, by name. It has the launcher, Node.js and every app. */
  readonly project: Readonly<Record<string, string>>;
  readonly apps: ListedApp[];
}
