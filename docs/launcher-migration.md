# Launcher migration

Replace the custom module delivery system with pnpm-managed installations. This branch keeps production working until the entire replacement is verified.

## First implementation boundaries

The delivery dry run builds a bounded snapshot from the exact releases already approved by the existing checker and delivery logic. The standalone snapshot workflow is removed. The draft PnpmInstaller stages an exact version with native pnpm, existing supply-chain settings, scripts disabled and a separate short-lived registry credential. It accepts a CI-approved frozen lockfile, verifies its SHA-256 before and after pnpm runs, checks the installed package manifest and entry, and activates by renaming the staged directory. Unit tests use a fake pnpm invocation. The installer is not wired into production: CI must first produce and validate registry-specific lockfiles, including root archive integrity and the full dependency closure. pnpm's own frozen-lockfile integrity checking is used instead of implementing a lockfile parser in the launcher.

## Cutover requirements

1. Bootstrap pinned official standalone pnpm on Windows and Linux; verify artifact hashes and pnpm 12.29.0 / Node 26 runtime management. Consolidate the duplicated Node bootstrap only after real platform tests.
2. Reuse Managed OAuth, with a registry-specific resource and separate credential state. Never assume the page token is valid for the package host. Do not pass secrets into apps.
3. Generate package-relative entry and integrity in the catalogue. Verify lockfile root resolution and dependency closure against the approved registry; use a frozen lockfile for reproducible installation. Keep all real module paths inside the app read boundary.
4. Stage and activate only after validation. Preserve app folders and rollback; never mutate a running version. Keep the existing process permission boundary, relay, identity and contract.
5. Package the launcher with pnpm and remove custom launcher/app packing, module extraction and manual runtime updates only after compatibility tests. The launcher is trusted infrastructure, not a compliant app; the registry policy must account for it explicitly.
6. Verify encoded scope routing, authenticated pnpm installation, package version retention and Access enforcement before any Cloudflare deployment.

No new dependencies or live Cloudflare writes are introduced by this draft. The existing cost admission gate remains unchanged.

## Standalone toolchain candidate

`src/bootstrap/toolchain.sh` and `toolchain.ps1` provision pnpm 12.29.0 from the official GitHub release with pinned SHA-256 digests for Linux and Windows (x64 and arm64), then use `pnpm runtime set node 26.15.0 -g` with an isolated PNPM_HOME and global Node shims disabled. They do not modify system PATH or shell profiles. The pnpm release metadata is https://github.com/pnpm/pnpm/releases/tag/v12.29.0 and runtime command documentation is https://pnpm.io/cli/runtime. The candidate is not served or invoked by the current launcher yet. Verify real fresh installations, reruns, permissions, paths and cleanup on both platforms before replacing the legacy bootstrap. Linux musl is not supported by this candidate.

## Shared OAuth client

The existing SignIn class now supports a registry resource with independent refresh credentials and no dynamic identity endpoint. Page identity remains unchanged. The registry token is only for packages.gunesis.net. The local browser callback and installer wiring remain pending; the Access application must be approved and verified before real use.

## Original package catalogue

The existing AppPacker now reports original package-relative entry and release integrity as well as the legacy representation. Delivery passes those directly to the temporary static snapshot, removing the separate release lookup map. The snapshot includes catalogue.json. This is not yet a runnable launcher catalogue: frozen lockfiles and dependency closure must still be produced and verified before activation. No new live endpoints are enabled.

## Supply-chain compatibility

Registry snapshots preserve valid publication timestamps for approved versions and upstream signature and attestation metadata. These are inputs to pnpm trust policies; do not turn off minimumReleaseAge, trustPolicy or frozen-lockfile verification to accommodate a mirror. Verify against real pnpm before cutover. The dependency closure and portable lockfile generation are still outstanding.

The snapshot rejects direct, optional and peer dependencies on scoped names absent from the approved selection, including npm aliases targeting the organisation. This is a preliminary fail-closed check, not a version-range resolver or a complete transitive closure proof. Non-app libraries are not automatically approved. Native pnpm resolution against the snapshot remains necessary before portable lockfiles can be emitted.

## Supporting libraries

The delivery dry run reads the existing pnpm installation's production dependency graph via `pnpm list --prod --depth Infinity --json`. `src/supporting-libraries.json` explicitly approves exact name/version/integrity triples; it starts empty, so no library is exposed by default. Only required approved versions are copied, and libraries are omitted from catalogue.json. Unapproved scoped dependencies fail the snapshot. This is a graph of the current platform's installed dependencies, not yet a portable lockfile or proof of optional dependencies on every platform. No live deployment is enabled.

## Portable lockfiles

The dry run retains the pnpm-generated lockfile from each already-installed app and relocates explicit approved scoped tarball resolutions to the static registry. The relocation accepts only the observed pnpm v9 inline resolution shape, checks approved integrity and rejects remaining GitHub registry URLs. Hash-addressed lockfiles are included in the bounded snapshot and referenced by catalogue.json. This is intentionally conservative: other lockfile shapes fail rather than silently rewriting arbitrary YAML. It is not a full lockfile validator; a native frozen install against the mirror, cross-platform optional dependency checks, and validation of the complete graph are still mandatory before activation. No live deployment is enabled.

## Launcher registry adapter

The authenticated RegistryFiles reader validates catalogue records and fetches only hash-addressed lockfiles from packages.gunesis.net. RegistryAppInstaller joins an exact registry release to the existing page-approved app and reuses the existing folders and runner interfaces. It is not yet selected by main.ts: native pnpm integration, registry OAuth callback and frozen-lockfile verification against the mirror remain prerequisites. No fallback to GitHub credentials is added.

## Launcher wiring

The build-time Settings.registry switch selects the registry-backed installer in main.ts, with the existing local server and browser cookie checks protecting the registry OAuth start and callback. It uses a private standalone pnpm executable and reuses unchanged installations within the running launcher. Normal delivery does not set this switch. No live Access or deployment changes are enabled. Persistent installation reuse, safe retirement cleanup, full lockfile validation, and pnpm-managed launcher/runtime updates still need work; the legacy self-updater remains in this intermediate build.

## Native launcher package entry

The launcher directory has a private package manifest and a native TypeScript process entry. Direct execution of main.ts uses an explicit absolute CF_INFRA_HOME, fixed production page settings, the registry installer, and no legacy Node/self-update operation. The legacy packed entry retains its original behaviour. The package is not published or yet included in the snapshot: it needs a trusted infrastructure release policy, native pack verification and bootstrap installation. Node 26 must be tested with native TypeScript inside node_modules (including its experimental type-stripping restrictions) before selecting this path.

## Native TypeScript in installed packages

Node 26 does not automatically strip TypeScript inside node_modules. The packaged launcher uses a small synchronous Node module load hook with the built-in stripTypeScriptTypes API, leaving module resolution to Node. The trusted bin.mjs and isolated run-app.mjs import this hook before their TypeScript entry. No compiler, bundler or dependency is introduced. The legacy packed path does not use the hook. A subprocess test exercises a real node_modules fixture. Production permission-boundary and native pnpm installation tests are still required before activation.

## Trusted launcher archive

Delivery packs the local private launcher package using native pnpm pack with lifecycle scripts disabled and no Cloudflare or GitHub credentials in the child environment. The bounded snapshot includes its content-addressed tarball and a separate launcher.json descriptor, not an application catalogue entry. The upstream package name is reserved. This avoids publishing to GitHub Packages and avoids assigning different bytes to the same immutable archive URL. Bootstrap must obtain the authenticated descriptor and verify the archive before native installation; no live distribution is enabled. The Windows loader test now passes a file URL to Node --import instead of a drive-letter path.

## Native archive integration test

The existing launcher test suite now packs the real trusted package, installs its local archive offline in a temporary project with scripts disabled, verifies its installed version, and executes its installed entry with an isolated CF_INFRA_HOME and --stop. The pnpm entry is obtained from the enclosing pnpm invocation rather than relying on shell command shims on Windows. This test does not start the HTTP listener, execute application code, or contact Cloudflare. The package entry checks the real executable path to handle pnpm symlinks.

## Archive layout and installation reuse

The native archive now preserves launcher/ and relay/ sibling directories, so existing relative imports resolve without rewriting. The subprocess integration test uses the installed launcher/bin.mjs. The native installer uses a lockfile-hash directory and checks the installed manifest, entry containment and lockfile before reuse across launcher restarts. The registry catalogue is fetched once per update. Old package directories are not removed while a process may still use them; retirement cleanup is outstanding. The full native archive test had previously failed on both platforms because relay/ was omitted. The fix requires CI confirmation.

Startup cleanup keeps the two most recent completed lockfile installations per app, and is invoked only before app registration. It does not touch app data folders. Existing in-flight processes and incomplete directories are left alone. The persistent-reuse test now expects one pnpm invocation for two identical installations.

## Trusted archive installer

The registry reader validates the launcher descriptor, exact origin, SHA-256 path and SHA-512 archive integrity. LauncherInstallation installs the verified local archive through pnpm offline in a new directory, leaving earlier versions intact. The bootstrap and activation wiring still require integration; no live deployment is enabled.

## Native launcher update staging

The authenticated descriptor is checked against the installed content hash before downloading. A new archive is installed offline in its own directory, verified by launching the package's no-network --verify-install mode, and recorded atomically for the next startup. Running processes are not interrupted. The startup script still needs to consume the pointer. Archive source line endings are normalized before pnpm pack, fixing ERR_PNPM_BIN_CRLF on Windows.

## Bootstrap CI and activation

The CI bootstrap matrix sets `CF_INFRA_TEST_NATIVE=1`. It builds the real archive and runs the generated script twice in a private path containing spaces. Verification loads the installed launcher without opening a listener or contacting either Access application. Linux testing reproduced pnpm's global bin PATH check and a package manager metadata lookup in offline projects. The toolchain prepends its bin directory for setup only. Temporary projects pin the already provisioned executable with engines.pnpm so packing and launcher installation can run offline. The initial bootstrap embeds the same installation, verification, atomic pointer and selection code used by registry updates.
