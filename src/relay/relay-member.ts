import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What the relay knows about a connection. Cloudflare keeps it with the connection while the relay sleeps. */
export interface RelayMember {
  readonly id: string;
  readonly since: number;
  readonly identity: Identity;
  readonly count: number;
  /** Whether the computer proved that it is the host. */
  readonly host: boolean;
  /** What the computer has to sign to become the host. Absent if it did not ask, or answered already. */
  readonly nonce?: string;
}
