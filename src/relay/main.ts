/** Entry point of the Worker that has the relay. It only creates the class and connects it to Cloudflare. */
import { DailyCount } from './daily-count.ts';
import { DriveChannel } from './drive-channel.ts';
import { DriveFiles } from './drive-files.ts';
import { DriveSeal } from './drive-seal.ts';
import type { DriveSecrets } from './drive-secrets.ts';
import { DriveTokens } from './drive-tokens.ts';
import { Manifest } from './manifest.ts';
import { Relay } from './relay.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';

// Only Cloudflare has this.
declare const WebSocketPair: new () => [WebSocket, RelaySocket];

/**
 * Our ceiling is 16,100 requests a day, which is half of what is included in a month, on each of 31 days. A request is
 * 20 messages. A tenth is left for attempts to connect after the relay closed, because those are charged as well.
 */
const messagesPerDay = 16_100 * 20 * 0.9;

/** The Durable Object. There is one, for everyone. */
export class RelayObject extends Relay {
  constructor(state: RelayState, secrets: DriveSecrets) {
    const fetcher = (url: string, init: RequestInit): Promise<Response> => fetch(url, init);
    const seal = new DriveSeal(secrets.DRIVE_SEAL_KEY);
    super(state, () => {
      const { 0: webSocket, 1: socket } = new WebSocketPair();
      return { socket, response: new Response(null, { status: 101, webSocket } as ResponseInit) };
    }, new DailyCount(state, messagesPerDay), new DriveChannel(new DriveTokens(secrets, fetcher, seal), new DriveFiles(), seal, new Manifest(state)));
  }
}

/** The Worker has no address. Only the binding of the page's Worker reaches the relay. */
export default {
  fetch: (): Response => new Response(null, { status: 404 }),
};
