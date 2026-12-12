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

## Billing-source visibility (2026-12-12)

Cloudflare documents GET /accounts/{account_id}/billable-usage/info and GET /accounts/{account_id}/billable-usage (V1 Alpha). The latter defaults to the current billing period. V2 endpoints are Alpha and restricted; do not assume access. The read-only preflight now reports V1 coverage, active subscription count, validated record count and whether returned records contain positive billed cost. Missing, empty, malformed or unattributed records remain unknown. No raw billing rows, subscription identifiers or provider errors are printed. A false recordedPositiveCost means only that returned records had no positive cost, not that account spend is zero. Units and cumulative pricing quantities are not summed. V1 does not expose BillingPeriodEnd; no period end is fabricated. No report establishes confirmed headroom or changes live admission. Access through the existing CI token remains to be verified by the permanent preflight workflow.

Sources: https://developers.cloudflare.com/api/billing/usage/methods/get-v1/ ; https://developers.cloudflare.com/api/billing/usage/ ; https://developers.cloudflare.com/billing/manage/billable-usage/ ; https://developers.cloudflare.com/billing/manage/spend-management/ .

V1 coverage was verified with the existing CI token in run 48964153940: 32 validated records, no positive billed costs in those records, and admission blocked. V1 service names are display labels rather than stable metric IDs. The classifier groups safe service labels by consumed unit, pricing unit and billing period start; consumed and pricing quantities remain separate, cumulative pricing quantities are ignored, and duplicate interval/dimension records invalidate group totals. Missing or unsafe labels and invalid quantities remain unclassified; absent metrics are never zero. Group totals are retrospective diagnostic sums, not authoritative quota usage (including for storage units). No mapping to project ceilings is assumed until exact metric semantics are verified. The report excludes subscription and zone IDs and raw billing records. V2 catalog access has not been established.

Preflight run 48964636439 returned 32 validated billing records but all 32 were unclassified. The precise incompatibility was not established. Permanent classification diagnostics now count all failing fields using fixed field/reason codes, with separate duplicate-interval and quantity-overflow counts for groups. Counts can exceed the number of rejected records because one record may fail multiple checks. No raw rejected values are emitted and validation requirements are unchanged. Re-run the existing read-only preflight to establish the actual rejection reasons before adapting the classifier. Admission remains blocked.

Preflight run 48965264520 returned 33 records: all omitted ZoneId, 20 had empty ConsumedUnit, and seven had unsafe service labels (overlapping counts). The official V1 response schema lists ZoneId as optional and nullable, and explicitly permits empty ConsumedUnit when the unit is implicit in the service name. PricingUnit is never empty. The classifier accepts omitted/null ZoneId with a shared conservative duplicate identity and retains empty ConsumedUnit verbatim, marked implicit-unverified; it never substitutes PricingUnit. Missing units and invalid zone types still fail validation. Unsafe service labels remain rejected; their cause is not established. Observation counts distinguish documented optional/implicit fields from errors. No quota mapping or admission is inferred. See https://developers.cloudflare.com/api/billing/usage/methods/get-v1/ .

## Service-label rejection subreasons

The existing ServiceName.unsafe count is retained. Rejected nonempty string service labels additionally contribute fixed ServiceName.unsafe.* counts: excessive-length (over 80 UTF-16 code units), invalid-start (not ASCII alphanumeric), control-character (ASCII C0 or DEL), non-ascii, unsupported-punctuation (disallowed printable ASCII), potential-credential (existing GitHub token-prefix pattern), identifier-like (existing contiguous hexadecimal pattern of at least 24 characters), or other (fallback). Counts may overlap; they are not additional rejected records. The original safeLabel predicate remains unchanged and authoritative; these diagnostics are not evidence that a rejected label is safe. No raw rejected labels, substrings, hashes or identifiers are emitted. Unit diagnostics are unchanged. Re-run the existing read-only preflight before changing label acceptance or mapping metrics. Admission remains blocked.

## Rejected service-label character categories

Read-only preflight run 48966416496 confirmed seven unsafe service labels: all seven had unsupported printable ASCII punctuation, five also had non-ASCII characters. No other unsafe subreason was emitted. The permanent diagnostic now additionally reports ServiceName.character-category.* presence counts, once per rejected record per category: ASCII separator, bracket, quote, math/currency, special or other; Unicode general-category punctuation, separator, letter, mark, number, symbol, other or unclassified. Categories overlap across records and within a record, and are not counts of individual characters. Existing accepted ASCII characters and ASCII controls are excluded from these additional categories (controls retain their existing diagnostic). No raw characters, code points, positions, sequences or hashes are reported. The acceptance predicate and all admission safeguards remain unchanged. These broad categories cannot establish exact label identity or justify accepting arbitrary punctuation or Unicode; exact provider-documented label evidence is still required before changing acceptance or mapping metrics.
