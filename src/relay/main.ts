/** Entry point of the Worker that has the relay. It only creates the class and connects it to Cloudflare. */
import { Relay } from './relay.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';

// Only Cloudflare has these.
declare const WebSocketPair: new () => [WebSocket, RelaySocket];
declare const WebSocketRequestResponsePair: new (request: string, response: string) => object;

/** The Durable Object. There is one, for everyone. */
export class RelayObject extends Relay {
  constructor(state: RelayState & { setWebSocketAutoResponse(pair: object): void }, { HOST_KEY }: { readonly HOST_KEY: string }) {
    // Answered by Cloudflare without starting the relay, so that the host can find out whether its connection still works.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    super(state, HOST_KEY, () => {
      const { 0: webSocket, 1: socket } = new WebSocketPair();
      return { socket, response: new Response(null, { status: 101, webSocket } as ResponseInit) };
    });
  }
}

/** The Worker has no address. Only the binding of the page's Worker reaches the relay. */
export default {
  fetch: (): Response => new Response(null, { status: 404 }),
};
