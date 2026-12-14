import type { ListedApp } from './listed-app.ts';

/** The page identifies applications and their approved wiring. */
export interface AppList {
  readonly apps: ListedApp[];
}
