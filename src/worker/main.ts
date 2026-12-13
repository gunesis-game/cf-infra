/** Entry point of the Worker behind the page. It only creates the classes and connects them. */
import { AccessTokens } from './access-tokens.ts';
import { PageWorker } from './page-worker.ts';
import type { WorkerEnvironment } from './worker-environment.ts';

// Kept between requests, because it remembers the keys of Access.
let worker: PageWorker | undefined;

export default {
  fetch(request: Request, { ISSUER, AUDIENCE, RELAY }: WorkerEnvironment): Promise<Response> {
    worker ??= new PageWorker(new AccessTokens(ISSUER, AUDIENCE, (url) => fetch(url)), RELAY);
    return worker.fetch(request);
  },
};
