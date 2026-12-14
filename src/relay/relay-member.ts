import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What the relay knows about a connection. Cloudflare keeps it with the connection while the relay sleeps. */
export interface RelayMember {
  readonly id: string;
  readonly since: number;
  readonly identity: Identity;
  readonly count: number;
  /** What the computer has to sign to prove which one it is. Absent after its answer. */
  readonly nonce?: string;
  /** The public key of the computer, after it proved that. */
  readonly computer?: string;
}
