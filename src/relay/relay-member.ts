import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';
import type { Channel } from './channel.ts';
import type { DayUse } from './day-use.ts';
import type { DriveAccess } from './drive-access.ts';

/** What the relay knows about a connection. Cloudflare keeps it with the connection while the relay sleeps. */
export interface RelayMember {
  readonly id: string;
  readonly since: number;
  readonly identity: Identity;
  /** How many messages came, without answers. */
  readonly count: number;
  /** Its part of the count of the day. Only `DailyCount` changes it. */
  readonly use: DayUse;
  /** Google Drive, if the launcher connected it. */
  readonly drive?: DriveAccess;
  /** Whether the launcher has a copy of the manifest of Drive, and hears of its changes. */
  readonly follows?: true;
  /** The channels that apps there are subscribed to: which start of the launcher said so, and when it last did. */
  readonly subscribed?: { readonly launcher: string; readonly at: number; readonly channels: readonly Channel[] };
}
