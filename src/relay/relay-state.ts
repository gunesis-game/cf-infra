import type { RelaySocket } from './relay-socket.ts';

/** The part of the state of a Durable Object that the relay uses. It does not use the storage. */
export interface RelayState {
  /** Takes a connection in a way that lets the relay sleep while it is open. */
  acceptWebSocket(socket: RelaySocket, tags: string[]): void;
  getWebSockets(tag: string): RelaySocket[];
}
