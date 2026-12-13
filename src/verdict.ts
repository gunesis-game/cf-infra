import type { Mount } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/mount.ts';

/** What the contract says about a package. */
export interface Verdict {
  /** False for packages that do not claim to be an app, such as libraries. */
  readonly app: boolean;
  /** Why an app does not comply; empty when it does. */
  readonly problems: string[];
  /** Absolute path of the file with the Bootstrap class. */
  readonly entry?: string;
  /** What a compliant app declares. Only the path of its URL means anything. */
  readonly mount?: Mount;
}
