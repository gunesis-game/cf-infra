import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { DriveAccess } from './drive-access.ts';

/** A connection of a launcher, as the channel `drive` sees it. */
export interface DriveConnection {
  /** A random text that stands for the connection while it is open. */
  readonly id: string;
  readonly identity: Identity;
  /** Google Drive, if the launcher connected it. */
  readonly access: DriveAccess | undefined;
  /** Keeps this with the connection from now on. */
  keep(access: DriveAccess | undefined): void;
  /** From now on, the launcher hears of every change of the manifest, and is asked for contents that it may have. */
  follow(): void;
  /** Returns false if the connection has ended. */
  send(head: object, body?: Uint8Array): boolean;
}
