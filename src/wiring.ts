import type { AppWiring } from './launcher/app-wiring.ts';

/** The part of what the contract package's `wiring` returns that is used here. */
export interface Wiring extends Pick<AppWiring, 'channel' | 'producers' | 'childProcesses'> {
  readonly app: { readonly file: string; readonly takes: readonly string[] };
  readonly consumer?: { readonly name: string };
  readonly folders: readonly { readonly name: string }[];
  readonly userFiles: readonly { readonly name: string }[];
  readonly sharedUserFiles: readonly { readonly name: string }[];
}
