import type { PackageRelease } from './package-release.ts';

/** A release and the exact lockfile approved for it by delivery. */
export interface RegistryRelease extends PackageRelease {
  readonly lockSha256: string;
  readonly lockPath: string;
}
