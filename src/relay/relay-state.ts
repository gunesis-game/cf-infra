import type { CountStorage } from './count-storage.ts';
import type { RelaySocket } from './relay-socket.ts';

/** The part of the state of a Durable Object that the relay uses. */
export interface RelayState {
  /** Takes a connection in a way that lets the relay sleep while it is open. */
  acceptWebSocket(socket: RelaySocket, tags: string[]): void;
  /** All of them without a tag. */
  getWebSockets(tag?: string): RelaySocket[];
  /** Only for the count of the day, never for anything of the apps. */
  readonly storage: { readonly kv: CountStorage };
}
