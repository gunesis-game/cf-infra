# Reference application

Permanent repository-local integration example. It uses the current kernel source through the native module preparation script, not a published package. The checked-in registration is deliberately hand-authored until the published-package consumer workflow is available; it is not claimed to be plugins:sync output.

- GET /health requires a valid Cloudflare Access assertion and returns a minimal non-personal JSON health result.
- Other methods return 405; unknown mounts return 404 after authentication.
- One hourly scheduled hook exercises logger only. No KV, storage, external network calls by the plugin, or paid-only features.

From repository root: `pnpm test`, then `pnpm exec node scripts/prepare-worker.ts apps/reference <new-output-directory>`.

Do not dispatch the live deployment or attach a domain until account-wide cost preflight and authorization are complete. Existing Google identity provider must be preserved.
