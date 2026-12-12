# Cost admission decision

The existing Workers Paid subscription is not a request cap. The account has no live Workers, KV namespaces or Durable Object namespaces according to preflight run 48956949333; it has three Access users. Historical Worker activity exists. The inventory does not include every shared billing SKU or external workload.

## Controls considered

- Workers Free: 100,000 requests/day, 10 ms CPU per invocation. Provider hard request limit is the full allowance, not the project ceiling of 50,000/day. Downgrading the existing subscription is not authorized.
- Workers Paid: no daily request limit; 10 million included requests and 30 million included CPU milliseconds per billing period. Our ceilings are 5 million requests and 15 million CPU milliseconds. Per-invocation CPU limits do not bound aggregate request or CPU usage.
- Product spending limits: block new invocations after estimated overage spending reaches a threshold and enforcement propagates. They are not a zero-overage guarantee, do not apply at 50% of included units and do not cover all products. No billing mutation is authorized.
- WAF and Workers rate limiting: useful defence in depth, but distributed counters and propagation delay are not a strict account-wide quota gate. Worker bindings run after an invocation has started.
- Access: explicit Google identities reduce exposure but cannot bound their request rates. An hourly cron alone is at most 744 nominal scheduled ticks in a 31-day period per Worker, excluding retries, other triggers and platform behavior. This is a planning estimate, not admission evidence.
- Kernel KV reservation: protects admitted backend operations, not the Worker or coordinator invocations that precede reservation.

## Decision

Keep deployment and custom-domain activation disabled, including direct command execution and real mutation transport. No cost exception has been granted. Continue local development, CI, package preparation and read-only preflight. Do not claim that a sampled estimate, zero inventory or a spending cap constitutes enforceable headroom. To proceed with live usage, a documented provider-side strict account-wide admission mechanism must be established, or the owner must explicitly approve a specific bounded exception to the 50% rule and any residual overage risk. No change to Google or billing is proposed by this decision.

## Sources

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/workers/platform/spend-management/
- https://developers.cloudflare.com/billing/manage/spend-management/
- https://developers.cloudflare.com/waf/rate-limiting-rules/
- https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/
