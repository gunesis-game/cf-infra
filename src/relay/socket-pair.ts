import type { RelaySocket } from './relay-socket.ts';

/** The relay's end of a new connection, and the answer that gives the other end to the launcher. */
export interface SocketPair {
  readonly socket: RelaySocket;
  readonly response: Response;
}
