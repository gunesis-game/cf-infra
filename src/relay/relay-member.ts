import type { Identity } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/identity.ts';

/** What the relay knows about a connection. Cloudflare keeps it with the connection while the relay sleeps. */
export type RelayMember =
  | { readonly role: 'user'; readonly id: string; readonly since: number; readonly identity: Identity; readonly count: number }
  /** `nonce` is what the computer has to sign. Absent once it did. */
  | { readonly role: 'host'; readonly since: number; readonly nonce?: string };
