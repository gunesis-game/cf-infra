# Reference application

Published kernel v1.0.0 consumer, with an exact configuration dependency and an ordinary repository-owned local plugin package. The plugin adapter source lives in local-packages/reference-health/adapters; plugins/ is generated output once the migration is complete.

Migration gate: the lockfile and generated registration must be obtained from the permanent Reference consumer workflow (refresh=true), reviewed and committed before normal frozen verification (refresh=false). Do not hand-author lockfile integrity or generated registration. Live deployment remains blocked.

- GET /health requires a valid Cloudflare Access assertion and returns a minimal non-personal JSON health result.
- Other methods return 405; unknown mounts return 404 after authentication.
- Hourly schedule uses logger only. No KV, storage or paid-only features.

Node 26 and pnpm 12.29.0 only. Registry authentication uses a scoped temporary auth file. Never commit a token. The reference plugin is not published; its local file dependency is reviewed and locked by pnpm.
