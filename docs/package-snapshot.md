# Static registry and launcher migration (draft)

The existing Deliver workflow is the sole discovery and contract-validation pipeline. Its dry run now also prepares a bounded, temporary registry snapshot of the exact approved app releases; it deletes the output and never uploads it. No new workflow, schedule or Cloudflare resource is activated. The deployed page remains unchanged during migration.

The next delivery model is original package tarballs, approved version metadata and a catalogue with package-relative entries and integrity. Preserve historical approved releases and their dependency closure; do not expose other scoped packages by accident. The launcher and contract tooling need an explicit trusted infrastructure distribution decision. The dry run validates the original packages independently of the retired module packer.

The launcher should bootstrap pinned standalone pnpm 12.29.0 and use Node 26, installing each approved app in its own staged project with exact version, lockfile, scripts and pnpmfile disabled, and existing supply-chain controls. Verify dependency integrity against the catalogue, preserve existing app folders, process isolation and relay behavior. A failed installation must leave running apps untouched. Reuse existing Managed OAuth implementation, but obtain a token for the registry resource, never reuse an app-audience token without verification. Keep credentials outside the app process and out of logs. Verify Windows and Linux standalone runtime, scoped encoded paths, pnpm authentication, cache behavior and transitive dependency resolution before cutover.

Target: one assets-only Worker, packages.gunesis.net, existing Google identity provider and reusable allow policy, zero runtime code for matched asset requests, no KV, R2, D1 or extra schedules. Snapshot ceilings: 2,000 files, 5 MiB per file, 100 MiB total, 50 package names. Cloudflare free-plan limits: https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/ . No live deployment or Access changes until admission and repository policy allow them. No GitHub Packages credential is needed by consumers after cutover; upstream remains unchanged for publishers.

This is an incremental migration, not an enabled registry. The dry run includes current releases and explicitly approved historical versions and lockfiles. Tests and live compatibility checks remain required.

## Deployment adapter

The draft RegistryPlatform checks the existing reusable Google/email policy, exact registry OAuth application, Worker ownership, disabled previews and custom domain before sending any private assets. It skips an unchanged manifest digest and uses the assets upload session for changed content. The script metadata contains no runtime module or storage binding. Live cost admission remains unchanged and rejects the registry upload session. This adapter is deliberately not connected to live delivery; alternative zone routes, API metadata compatibility, historical retention and end-to-end OAuth/pnpm behavior must be verified before activation. No new Access application or Worker is created by this code.

## Historical release approvals

The checked-in src/retained-releases.json starts empty. It can record explicitly reviewed exact name/version/SHA512 triples for historical apps and supporting dependencies. Delivery merges those approvals with current releases, verifies the original upstream archive integrity, and applies the same snapshot ceilings. It never copies arbitrary previous versions. Historical entries do not create active catalogue apps. Review the entire dependency closure before adding entries. This is manual retention of package archives and metadata, not yet automatic capture of previous approvals or retention of historical lockfiles. No package bytes or credentials are committed.

### Historical lockfiles

Reviewed historical lockfile sources can be supplied through src/retained-lockfiles.json with the SHA256 of the previously published portable lockfile. The dry run reconstructs each lockfile using the same approved-release integrity checks, requires the original digest, and includes it under the original content-addressed path. Duplicate active lockfiles are not written twice. Both retention policies start empty. Automatic capture is still pending; do not commit private dependency metadata to this public repository. If lockfile sources are private, an approved private source is needed before populating this policy.

## pnpm-first bootstrap candidate

The dry run now builds both self-contained native bootstrap scripts from the same pnpm-packed launcher archive as the registry. Each embeds the standalone pnpm provisioning script, initial launcher archive and SHA256, and a native startup helper. Provisioning precedes offline package installation and atomic launcher activation; an existing validated update pointer takes precedence. Both platform jobs run the scripts built into the candidate page. Live publication is disabled. Bootstrap and updates share one offline installer. Production cutover remains pending.

## Local registry verification

The delivery dry run now checks the root importer, exact scoped resolutions and the installable catalogue against the selected releases. Historical releases are retained for rollback only. The launcher reads the planned lockfiles and launcher archive back from the in-memory upload plan and verifies their digests. The bootstrap and registry must contain the same archive.

The loopback integration test packs a fixture, creates a snapshot, and uses real pnpm to install from a frozen lockfile with the production supply-chain settings. It substitutes a local origin and a fixture credential. On Linux, pnpm 12.29.0 sent authenticated encoded scoped metadata and tarball requests. This confirms client behaviour only. Cloudflare path normalization, Access token acceptance, alternative routes and cost admission still require verification before cutover.

## Published package rehearsal

Same-repository PRs exercise the pinned contract package and version 0.6.2 from commit 76c8a8d as libraries using exact repository lock integrities and a temporary retention policy. This test leaves the app catalogue empty and grants no production approval. The read-only organisation scan runs separately. No visible packages is an error. A scan containing only non-app packages reports the app replay as skipped.

For every approved app the delivery dry run replays the converted lockfile through the native frozen installer. A temporary authenticated loopback server serves the planned bytes. Only the origin changes in the test copy and its digest is recomputed. The installer receives a random local credential. No package scripts or app code run. The dry run compares pnpm production dependency edges, including transitive versions, aliases and optional dependencies, with the checked installation.

Scoped optional packages absent on the runner still require an exact supporting library or app approval and matching integrity in the lockfile. Tests cover an optional dependency nested below another package on Linux and Windows. Platform-specific installation on other architectures remains unverified.

Upstream metadata requests reject redirects. A GitHub archive may redirect once to the HTTPS package download host without passing any authorization header. The signed link is never included in the snapshot. Existing byte ceilings and SHA-512 verification apply to the downloaded bytes.

## Registry security verification

Read-only checks on 2026-12-14 found one visible account zone, no Worker routes and a reusable Google-only policy with explicit email addresses. The page uses Managed OAuth. The registry Worker, custom domain and Access application were absent. Incoming URL normalization was enabled. The zone inventory showed no legacy Page Rules or cache and rewrite phases. These observations cannot establish the effective response headers or scoped URL behavior.

RegistryPlatform.verify requires the existing policy and a dedicated Access audience, disabled OPTIONS bypass, a single production custom domain and disabled preview and workers.dev addresses. Use credentials with Zone Read and Workers Routes Read across the entire account for this check. Scoped credentials can hide zones. Incomplete inventories, more than 50 zones, alternate routes to the Worker and routes overlapping the registry host block verification. The snapshot and upload use the same private, no-store and nosniff headers. Changing this policy changes the snapshot digest.

After separate cost and security approval, use a protected fixture with no private packages to establish live compatibility. Confirm that Managed OAuth advertises HTTPS endpoints on the registry origin and accepts the launcher's loopback callback. Confirm sign-in, refresh and pnpm install with the registry audience. Cross-origin discovery fails closed.

RegistryPlatform.verifyEdge is a read-only integration check outside Deliver. Supply a fixture asset plan, one active app name, registry SignIn and fetch. After account preflight the launcher reader validates the planned catalogue, lockfile and launcher locally. The verifier also checks that the package metadata, tarball URL and SHA-512 integrity match the selected release before requesting a registry credential.

The check compares the planned bytes, media type and private cache headers for three metadata paths (%2f, %2F and literal slash), the catalogue, app lockfile, app tarball, launcher descriptor and launcher archive. Each authenticated read is followed by an anonymous request that must receive 401, 403 or an Access login redirect for the registry. This allows at most 16 asset requests for one fixture plus preflight and any OAuth refresh. It does not cover other releases or the page-hosted bootstrap scripts. Automated tests use local responses only. The existing cost guard still blocks registry writes.
