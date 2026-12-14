import { DailyCount } from '../src/relay/daily-count.ts';
import { Relay } from '../src/relay/relay.ts';
import type { RelaySocket } from '../src/relay/relay-socket.ts';
import type { RelayState } from '../src/relay/relay-state.ts';
import type { RelayNamespace } from '../src/worker/relay-namespace.ts';
import { FakeSocket } from './fake-socket.ts';
import { FakeStorage } from './fake-storage.ts';

/** Runs the relay as Cloudflare does when it sleeps after every message: each event gets a new object, and only the connections stay. */
export class FakeRelay implements RelayNamespace, RelayState {
  centralComputer = '';
  /** How often the relay was used, as Cloudflare counts it. */
  readonly counted = { connections: 0, messages: 0 };
  /** How many messages the relay takes on one day. */
  limit = Infinity;
  readonly storage = { kv: new FakeStorage() };
  readonly #sockets: RelaySocket[] = [];

  acceptWebSocket(socket: RelaySocket): void {
    this.#sockets.push(socket);
  }

  getWebSockets(): RelaySocket[] {
    return [...this.#sockets];
  }

  idFromName(name: string): unknown {
    return name;
  }

  get(id: unknown): { fetch(request: Request): Promise<Response> } {
    if (id !== 'relay') throw new Error('there is one relay');
    return {
      fetch: (request) => {
        this.counted.connections++;
        return this.#relay().fetch(request);
      },
    };
  }

  async receive(socket: FakeSocket, message: string | ArrayBuffer): Promise<void> {
    this.counted.messages++;
    await this.#relay().webSocketMessage(socket, message);
  }

  closed(socket: FakeSocket): void {
    socket.readyState = 3;
    this.#relay().webSocketClose(socket);
  }

  #relay(): Relay {
    return new Relay(this, this.centralComputer, () => {
      const socket = new FakeSocket();
      // Node.js does not make a response with this status.
      return { socket, response: { status: 101, socket } as unknown as Response };
    }, new DailyCount(this.storage.kv, this.limit));
  }
}
