/** Entry point of the Worker behind the page. It only creates the classes and connects them. */
import { AccessTokens } from './access-tokens.ts';
import { IdentityWorker } from './identity-worker.ts';
import type { WorkerEnvironment } from './worker-environment.ts';

// Kept between requests, because it remembers the keys of Access.
let worker: IdentityWorker | undefined;

export default {
  fetch(request: Request, { ISSUER, AUDIENCE }: WorkerEnvironment): Promise<Response> {
    worker ??= new IdentityWorker(new AccessTokens(ISSUER, AUDIENCE, (url) => fetch(url)));
    return worker.fetch(request);
  },
};
