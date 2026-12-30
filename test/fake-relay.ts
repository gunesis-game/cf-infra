import { DailyCount } from '../src/relay/daily-count.ts';
import { DriveChannel } from '../src/relay/drive-channel.ts';
import { DriveFiles } from '../src/relay/drive-files.ts';
import { DriveSeal } from '../src/relay/drive-seal.ts';
import { DriveTokens } from '../src/relay/drive-tokens.ts';
import { Manifest } from '../src/relay/manifest.ts';
import { Relay } from '../src/relay/relay.ts';
import type { RelaySocket } from '../src/relay/relay-socket.ts';
import type { RelayState } from '../src/relay/relay-state.ts';
import type { AccessTokens } from '../src/worker/access-tokens.ts';
import { ChannelEntrance } from '../src/worker/channel-entrance.ts';
import { PageWorker } from '../src/worker/page-worker.ts';
import { RelayConnector } from '../src/worker/relay-connector.ts';
import type { RelayNamespace } from '../src/worker/relay-namespace.ts';
import { FakeGoogle } from './fake-google.ts';
import { FakeSocket } from './fake-socket.ts';
import { FakeSql } from './fake-sql.ts';
import { FakeStorage } from './fake-storage.ts';
import { FakeWebSocket } from './fake-web-socket.ts';

/** Runs the relay as Cloudflare does when it sleeps after every message: each event gets a new object, and only the connections stay. */
export class FakeRelay implements RelayNamespace, RelayState {
  /** How often the relay was used, as Cloudflare counts it. */
  readonly counted = { connections: 0, messages: 0 };
  /** How many messages the relay takes on one day. */
  limit = Infinity;
  readonly storage = { kv: new FakeStorage(), sql: new FakeSql() };
  /** What the relay calls for the channel `drive`. */
  readonly google = new FakeGoogle();
  readonly #seal = new DriveSeal(this.google.secrets.DRIVE_SEAL_KEY);
  readonly #sockets: RelaySocket[] = [];

  /** Our real Worker, in front of this relay. */
  worker(tokens: AccessTokens): PageWorker {
    return new PageWorker(tokens, { page: 'page', channels: 'channels' }, new RelayConnector(this, 1), new ChannelEntrance(new RelayConnector(this, 0.5)));
  }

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
    return new Relay(this, () => {
      const socket = new FakeSocket();
      // Node.js does not make a response with this status.
      return { socket, response: { status: 101, socket, webSocket: new FakeWebSocket(this, socket) } as unknown as Response };
    }, new DailyCount(this, this.limit), new DriveChannel(new DriveTokens(this.google.secrets, this.google.fetch, this.#seal), new DriveFiles(), this.#seal, new Manifest(this)));
  }
}
