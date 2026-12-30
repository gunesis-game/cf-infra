import type { RelaySocket } from './relay-socket.ts';

/** The part of the state of a Durable Object that the relay uses. */
export interface RelayState {
  /** Takes a connection in a way that lets the relay sleep while it is open. */
  acceptWebSocket(socket: RelaySocket): void;
  getWebSockets(): RelaySocket[];
  /** Permanent. Only for the count of the day while no connection is open, and the manifest of Drive. Never for what apps send, or what is in a file. */
  readonly storage: {
    readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
    readonly sql: {
      /** In bytes. */
      readonly databaseSize: number;
      exec(query: string, ...values: (string | number)[]): { toArray(): Record<string, unknown>[] };
    };
  };
}
