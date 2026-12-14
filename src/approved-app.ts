import type { PackageRelease } from './launcher/package-release.ts';
import type { ListedApp } from './launcher/listed-app.ts';

/** An app that is ready for the page. */
export interface ApprovedApp {
  readonly listed: ListedApp;
  readonly release: PackageRelease;
  readonly dependencyGraph?: unknown;
  readonly lockfile?: string;
}
