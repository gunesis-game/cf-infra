/** Entry point of the Worker behind the page. It only creates the classes and connects them. */
import { AccessTokens } from './access-tokens.ts';
import { ChannelEntrance } from './channel-entrance.ts';
import { PageWorker } from './page-worker.ts';
import { RelayConnector } from './relay-connector.ts';
import type { WorkerEnvironment } from './worker-environment.ts';

/** Programs outside may use up half of the day, so that apps can always go on. */
const entranceShare = 0.5;

// Kept between requests, because it remembers the keys of Access.
let worker: PageWorker | undefined;

export default {
  fetch(request: Request, { ISSUER, AUDIENCE, CHANNELS_AUDIENCE, RELAY }: WorkerEnvironment): Promise<Response> {
    worker ??= new PageWorker(
      new AccessTokens(ISSUER, (url) => fetch(url)),
      { page: AUDIENCE, channels: CHANNELS_AUDIENCE },
      new RelayConnector(RELAY, 1),
      new ChannelEntrance(new RelayConnector(RELAY, entranceShare)),
    );
    return worker.fetch(request);
  },
};
