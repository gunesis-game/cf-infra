import type { AppWiring } from './launcher/app-wiring.ts';

/** What the contract package says about an app that complies: everything needed to build it. */
export interface CompliantApp {
  /** As the author declared it. Only its path means anything. */
  readonly pathUrl: URL;
  /** Absolute path of the file whose only export is the Bootstrap class. */
  readonly entry: string;
  readonly wiring: AppWiring;
}
