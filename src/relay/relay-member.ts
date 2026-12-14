import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What the relay knows about a connection. Cloudflare keeps it with the connection while the relay sleeps. */
export interface RelayMember {
  readonly id: string;
  readonly since: number;
  readonly identity: Identity;
  readonly count: number;
  /** Present if an app that answers questions runs there: which start of the launcher said so, and when it last did. */
  readonly answering?: { readonly launcher: string; readonly at: number };
}
