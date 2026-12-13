import type { CompliantApp } from './compliant-app.ts';

/** What the contract says about a package. */
export interface Verdict {
  /** False for packages that do not claim to be an app, such as libraries. */
  readonly app: boolean;
  /** Why an app does not comply; empty when it does. */
  readonly problems: string[];
  /** Only for an app that complies. */
  readonly compliant?: CompliantApp;
}
