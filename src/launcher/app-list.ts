import type { ListedApp } from './listed-app.ts';
import type { NodeRelease } from './node-release.ts';

/** The list on the page: what a computer needs to run the apps. */
export interface AppList {
  readonly node: NodeRelease;
  readonly launcher: { readonly file: string; readonly sha256: string };
  readonly apps: ListedApp[];
}
