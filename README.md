# cf-infra

Cloudflare infrastructure and the Gunesis application Kernel.

## Development

Use Node.js 26 and pnpm 12.29.0 exclusively. See [AGENTS.md](AGENTS.md) and the [architecture](docs/plugin-architecture.md).

The workspace contains the contract v1 runtime validators, initial pnpm security policy, Access JWT verification and initial Kernel invocation runtime. Logger is available; KV is disabled until quota-safe provisioning is implemented. The packages remain private until their runtime and release process are complete.

The initial dependency policy requires a seven-day minimum release age for external dependencies, disallows trust downgrades, blocks exotic transitive dependencies, and requires explicit build approval. No dependency builds are currently approved.

Run `pnpm run check:toolchain` and `pnpm test`.

## Workflows

- CI: checks the toolchain, installs dependencies, runs tests and audits dependencies. CI requires the committed frozen lockfile and runs weekly as well as on changes.

- Setup Access policy: manually create or update a named reusable Google-only Allow policy using an explicit comma-separated email allowlist. Use the `CF_ACCOUNT_ID` repository variable and `CF_INFRA_TOKEN` secret. Names are prefixed with `cf-infra-`; existing conflicting or unmanaged policies are refused.
- Setup Access app: manually create a self-hosted Access application for an explicit hostname and an existing managed policy. Existing matching configurations are left unchanged; conflicting configurations require review. Google is discovered and never modified.

No Cloudflare resources have been provisioned by these workflows yet.

Registry credentials belong in a trusted user-level auth file, not the repository `.npmrc`.

Plugin synchronization uses `kernel.grants.json` in the app root and generates an owned `plugins/` tree. Run `pnpm run plugins:sync` explicitly only after reviewing plugin code; the published CLI is not yet available.

- Publish Kernel packages: explicitly confirmed manual release from main, with matching package versions. Prepares native JavaScript, checks both versions, then publishes with the candidate tag. Public visibility and promotion require review. No release has been initiated.

Worker deployment transport: `scripts/deploy-worker.ts` uploads a reviewed, prebuilt directory of native JavaScript ES modules using the REST API. It requires an existing Google-only Access application and policy, sets the Access bindings, disables workers.dev and preview URLs, and reconciles the hourly cron. Custom-domain attachment is a separate manually confirmed workflow.

- Deploy Worker: manually confirmed main-branch staged upload. Inputs: reviewed `apps/<application>` directory containing `worker.ts`, managed Worker name, existing Access hostname and policy. Builds a restricted native module graph in a secret-free job, then uploads in a separate job. No public domain attachment during upload. External app repositories and general package resolution are not yet supported.

- Setup protected Worker domain: explicitly confirmed manual attachment from main. Inputs: managed Worker, existing Access hostname and policy, active zone ID. Requires matching Access bindings and disabled alternate endpoints; refuses existing DNS and conflicting attachments. Token needs Worker Scripts read/write, Access read, Zone read and DNS read as applicable. Never creates a zone or changes Google.

## Reference application

`apps/reference` is a permanent logger-only native-module integration example with protected `/health` and hourly scheduled hook. CI covers registration and prepared JavaScript execution. It uses repository-local Kernel source and a reviewed manual registration; published package consumption and automatic sync integration remain outstanding. Do not dispatch live deployment until cost preflight and authorization are complete.

Release consumer regression test: CI packs both prepared packages and the reference plugin into local tarballs using pnpm, installs them offline in a disposable application, runs the installed sync command twice, checks the installed policy hook and builds the installed Kernel JavaScript graph. The test does not contact the publishing registry or verify pnpm's config-plugin activation mechanism. No package release is triggered.

The offline consumer fixture uses the already installed, explicitly checked pnpm 12.29.0 executable rather than asking pnpm to resolve a new package-manager dependency offline. Registry consumers must retain their pinned packageManager and use `pnpm add --config --save-exact @gunesis-game/pnpm-plugin-cf-kernel@1.0.0` after publication; commit the generated config dependency integrity and lockfile. Config dependencies require registry metadata, so the local tarball regression test cannot establish registry activation. A local pnpmfile bridge exercises the packaged hook without claiming equivalent registry installation.

Consumer CLI convention: the installed binary is `cf-plugins-sync` (portable executable name); declare `"scripts": {"plugins:sync": "cf-plugins-sync"}` in the consuming application's package.json and invoke `pnpm run plugins:sync`. The previous colon-containing binary was not found by pnpm in consumer CI. The revised naming passed CI run 48952299933.

Coordinated release safeguards validate both prepared manifests before upload and again before publication, reject any existing version or ambiguous registry response, and check registry visibility of both exact versions after candidate publication. The registry does not provide an atomic two-package publish; partial releases require owner review. Public package visibility and registry-based configuration dependency activation must be verified before any promotion. No automatic promotion or deletion is enabled.

- Verify and promote Kernel candidates: manual exact-version workflow. With confirm false it only checks public visibility, repository linkage, candidate integrity, registry configuration-dependency installation, effective pnpm policy, installed runtime and CLI. With confirm true a separate packages-write job promotes both verified candidates and checks latest tags. Both jobs share the release concurrency group with publishing. Registry tag updates are not atomic; partial promotion requires owner review. The effective config query and registry behavior have not yet been exercised against published packages; failures block promotion. No live registry workflow has run.

Plugin sync now includes pre-import manifest and adapter source conformance checks. These catch common forbidden dependencies and imports, not all possible code or transitive dependencies. Only reviewed plugin code is supported.

Plugin authors can run `pnpm exec cf-plugin-check` from the prepared plugin package root after installing the Kernel peer. Use `--execute-reviewed` only for reviewed code in a secret-free environment to validate the default adapter object. Runtime exports initially support explicit JavaScript files under dist/ (no wildcard or conditional exports). Both sync and the standalone command check the packaged runtime files and declared import boundaries. This is restricted static analysis, not a sandbox or a transitive dependency audit. Application deployment still needs package-runtime module resolution.

Native module preparation now follows explicit installed ESM package exports from matching plugin adapters and declared runtime dependencies, preserving separate module identities for distinct installed package locations. It rejects built-ins, Cloudflare packages, undeclared imports, escaping paths and output collisions. Only explicit JavaScript exports and restricted one-line imports are supported; conditional exports, CommonJS, arbitrary package loaders and workspace symlinks outside the application are not supported. Build only reviewed packages with frozen installs. No live deployment has been performed.

Deployment preparation now checks the toolchain, runs frozen installs with lifecycle scripts disabled, audits repository and application dependencies, synchronizes reviewed installed plugins without registry credentials, and rejects tracked, untracked or ignored generated adapter drift. The existing source-only reference app is an explicit exception to installed-package synchronization until converted to a real consumer. Other apps require a committed app lockfile and installed Kernel. Live upload is intentionally disabled in the workflow until account-wide cost admission is resolved; confirmed dispatch currently prepares modules only. The separate domain workflow must not be dispatched while cost preflight remains unresolved.

- Cloudflare cost preflight (read only): manual inventory of Workers, KV namespaces, Durable Object namespaces, Access users and existing product-level spend policies. No billing changes or resource writes. Missing permissions or incomplete collections are reported as unavailable, never zero. Requires corresponding resource read and billing read permissions. Admission is deliberately blocked even on successful inventory: spend policies are not 50% usage caps. Live Worker upload and custom-domain attachment jobs are disabled until enforceable aggregate cost controls exist.

The read-only cost preflight now also queries account-wide GraphQL analytics for Worker invocations, KV operation types and Durable Object invocations. It reports UTC day and calendar-month estimates against 50% free/paid allowance ceilings. Calendar month is not asserted to equal the billing period. Empty results, missing action types, errors and truncated responses remain unknown. Adaptive analytics can be delayed/sampled and do not establish billing-authoritative usage; confirmed headroom is always null. CPU, duration, storage, shared SKUs and billing-period authoritative consumption remain unmeasured. Analytics read permission is required. No extra scheduled polling or live resource activation is enabled. Sources: https://developers.cloudflare.com/workers/platform/pricing/ ; https://developers.cloudflare.com/kv/platform/pricing/ ; https://developers.cloudflare.com/durable-objects/platform/pricing/ ; https://developers.cloudflare.com/analytics/graphql-api/sampling/ .

Cost diagnostics additionally report active subscription period dates, Worker CPU percentiles, raw Durable Object CPU sum, and raw storage maxima from documented KV and Durable Object analytics datasets. These are diagnostics, not account storage sums, billable duration, or billing-authoritative CPU totals. No unit conversion or inference of account-wide stored bytes from a maximum is performed. Missing/ambiguous responses remain unknown. Billing-period usage, billable GB-seconds, total account storage, and shared SKU consumption remain unresolved; live admission stays blocked. See https://developers.cloudflare.com/kv/observability/metrics-analytics/ and https://developers.cloudflare.com/durable-objects/observability/metrics-and-analytics/ .

The preflight selects the unique active workers_paid subscription period when available, uses its exact start for timestamp-based Worker analytics, and includes the start date conservatively for date-only datasets. The latter can include activity preceding the actual billing start. Missing or ambiguous subscription periods fall back to UTC calendar-month estimates with an explicit label. Analytics failures are classified by safe reason and optional HTTP status; raw provider messages, credentials and response bodies are never logged. The report remains advisory and admission remains blocked.

Cost admission decision: live Worker upload and domain attachment now fail closed at the command entrypoints and at the shared real Worker API mutation client, in addition to disabled workflow jobs. Tests can exercise transport logic with injected mock clients; that does not authorize live writes. No environment-variable override exists. Workers Paid spending limits are delayed and apply after included usage, WAF/rate-limit counters are not strict account-wide admission, and Free-plan request limits stop at the full allowance rather than our 50% ceiling. See docs/cost-admission.md. The latest live preflight before this change (run 48956949333) verified zero Workers/KV/DO namespaces, three Access users and no enabled Workers/DO blocking spend policies; historical usage was sampled. The revised billing-period diagnostics require another manual run.

Release readiness checks now validate actual runtime and CLI files and executable headers, restore both CLI executable modes after artifact download, disable lifecycle scripts on release preparation, and refuse promotion when current latest tags differ, the candidate pair does not match, or a downgrade would occur. Registry promotion remains non-atomic; partial updates require manual recovery. No publication or promotion has been initiated.

Release artifacts are bound to the exact workflow source commit and coordinated package version by a deterministic SHA-256 digest over directory paths and file bytes. The preparation job passes the digest separately as a job output; publication verifies the downloaded directory before executing registry writes. Unexpected directories, hidden entries, symlinks and oversized releases fail closed. File modes are intentionally excluded because artifact transfer does not preserve them; both CLI modes are restored separately. This is intra-workflow integrity, not independently signed provenance or registry tarball verification. No publication is triggered by CI.

Registry integrity: candidate publication now packs both verified release directories with pnpm and publishes the exact archives. Immediately afterward, it verifies registry metadata SHA-512 and downloaded archive bytes against the local archive digest. Promotion reconstructs archives from the reviewed workflow source and repeats both checks before consumer execution; if the source changed or pnpm packing is not byte-reproducible across jobs, promotion fails closed. Registry downloads are restricted to the authenticated GitHub Packages origin with redirects disabled and bounded size. No independent cryptographic provenance signature is claimed. No live publication has been performed.

Both publication and promotion use scripts/pack-release.ts, which validates the coordinated release, checks Node 26 and pnpm 12.29.0, normalizes directory/file modes (including executable CLI modes), and packs both packages into a fresh archive directory. The permanent reproducibility test independently prepares and packs both packages, changes source file metadata in one copy, and compares SHA-512 results. This checks repeatability in CI, not every possible runner or future runtime version. First release remains manual: publish v1.0.0 candidates only after CI passes, confirm public visibility for both packages, then verify/promote on matching package sources. GitHub Packages may require manually setting visibility to public; do not promote private packages. Actual registry behavior, consumer configuration activation and coordinated promotion remain unverified until the first publication. Cloudflare deployment is not part of either release workflow.

First candidate publication run 48958368928 passed all 73 tests and artifact integrity but stopped before publication because the version-specific GitHub Packages GET endpoint returned HTTP 405. The registry preflight now reads authenticated package-level metadata, checks exact version membership for both packages before any upload, and rejects malformed responses, existing versions and unexpected HTTP status codes. A package-level 404 is treated as not visible/absent to the publishing credential; registry immutable-version enforcement remains the final duplicate guard. Retry with a new dispatch from main, not a rerun of the old commit.

Candidate publication run 48958687253 published both v1.0.0 packages, then failed on the registry archive redirect. Do not republish. The downloader now handles up to five explicit HTTPS redirects to restricted GitHub package/download hosts, permanently strips Authorization on leaving the original registry origin, rejects other destinations and keeps the original SHA-512 and size checks. Signed redirect URLs are not logged. The actual redirect host was not recorded in the original run; the allowlist must be verified through the existing candidate verification workflow. Run promotion with confirm=false first to verify without changing tags.

Candidate verification run 48959048048 passed archive reconstruction but rejected an unrecognized download hostname. The permanent verifier now reports only the normalized DNS hostname on rejection, never URL paths, queries, fragments, credentials or raw Location headers. Successful archive checks identify the package and version. The existing exact-host allowlist and credential stripping remain unchanged pending actual evidence of the destination. Use the existing verification workflow with confirm=false; do not republish or create a temporary diagnostic workflow.

Verification run 48959250453 identified pkg-npm.githubusercontent.com as the actual GitHub Packages redirect destination. The exact hostname is now allowed for HTTPS archive downloads, without forwarding registry authorization. Signed URL confidentiality, redirect limits and SHA-512 checks remain enforced; no wildcard added. Verify the existing v1.0.0 candidates with confirm=false before promotion.

Before adding the policy config dependency, set the following in the consumer pnpm-workspace.yaml:

```yaml
bootConfig:
  minimumReleaseAge: 10080
  minimumReleaseAgeExclude:
    - '@gunesis-game/*'
  minimumReleaseAgeStrict: true
```

The config plugin cannot exempt itself before installation. pnpm 12.15+ supports bootConfig; this preserves the seven-day external dependency cooldown and the existing trusted organization exception. Run 48959493672 proved that both registry archives and public visibility checks passed, but pnpm rejected the fresh policy release under its default 24-hour bootstrap cooldown. Use --save-exact for the configuration dependency; pnpm 12.12+ stores its integrity in the dedicated boot document of pnpm-lock.yaml, not necessarily in pnpm-workspace.yaml. The verifier checks the exact declaration and presence of the independently verified SHA-512 in the lockfile. Commit both files. See https://pnpm.io/config-includes and https://pnpm.io/config-dependencies. No package changes or republication required.
