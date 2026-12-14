# Launcher migration

The deployed page and relay remain unchanged. The dry run builds a separate native candidate and a [bounded registry snapshot](package-snapshot.md). It deletes both after verification. Nothing here grants live admission.

## Entry points

The native package starts at `launcher/bin.mjs`. Its `main.ts` requires an absolute `CF_INFRA_HOME` and selects a private pnpm executable, registry client and frozen installer. The page contains only the static UI, apps.json and two self-contained native scripts at the existing download URLs. LauncherRuntime handles foreground commands, single-instance startup, browser sign-in, local requests and relay traffic. A verified update becomes active on the next start. No running app is interrupted for a launcher upgrade.

The launcher and isolated app use a Node 26 synchronous load hook for TypeScript inside node_modules. It leaves module resolution to Node and runs under the process's existing permissions. CI installs the actual archive, starts its isolated app entry, and checks that an installed TypeScript fixture cannot read a sibling file. App processes receive an empty environment.

## Credentials and application updates

Page sign-in establishes identity. The separate Managed OAuth flow for packages.gunesis.net uses its own callback, resource, refresh state and bearer token. The authenticated page determines wiring and computer assignment. The registry catalogue must match the selected package and version. Its SHA-256 pins the frozen lockfile for each app. pnpm receives a temporary host-scoped auth file outside the app tree, with scripts and pnpmfile disabled. It checks archive integrity under the existing supply-chain settings.

Completed installations live in lockfile-hash directories. Before reuse the installer checks the lockfile, manifest and resolved entry containment. A failed update leaves the previous process running. Startup cleanup keeps two completed versions per app and leaves app data alone.

## Supporting libraries

The delivery dry run reads the existing pnpm installation's production dependency graph via `pnpm list --prod --depth Infinity --json`. `src/supporting-libraries.json` explicitly approves exact name/version/integrity triples; it starts empty, so no library is exposed by default. Only required approved versions are copied, and libraries are omitted from catalogue.json. Unapproved scoped dependencies fail the snapshot. This is a graph of the current platform's installed dependencies, not yet a portable lockfile or proof of optional dependencies on every platform. No live deployment is enabled.

## Portable lockfiles

The dry run retains the pnpm-generated lockfile from each already-installed app and relocates explicit approved scoped tarball resolutions to the static registry. The relocation accepts only the observed pnpm v9 inline resolution shape, checks approved integrity and rejects remaining GitHub registry URLs. Hash-addressed lockfiles are included in the bounded snapshot and referenced by catalogue.json. This is intentionally conservative: other lockfile shapes fail rather than silently rewriting arbitrary YAML. It is not a full lockfile validator; a native frozen install against the mirror, cross-platform optional dependency checks, and validation of the complete graph are still mandatory before activation. No live deployment is enabled.

## Native launcher updates

Delivery packs the dependency-free launcher and its relay imports offline. The trusted package name is reserved. The bootstrap embeds the same bytes described by launcher.json. Registry updates validate origin, path, SHA-256 and SHA-512 before staging in a fresh directory. After a successful no-network verification, the installer atomically replaces native-launcher.json. The next bootstrap follows that pointer, preserving the running version.

Use `--remove` on Linux or `-Remove` on Windows to stop the launcher and remove the native installation and saved sign-ins. The scripts preserve app data under folders/ and any existing legacy installation. Removal does not provision a new toolchain.

## Bootstrap CI and activation

The CI bootstrap matrix sets `CF_INFRA_TEST_NATIVE=1`. It builds the real archive and runs the generated script twice in a private path containing spaces. Verification loads the installed launcher without opening a listener or contacting either Access application. Linux testing reproduced pnpm's global bin PATH check and a package manager metadata lookup in offline projects. The toolchain prepends its bin directory for setup only. Temporary projects pin the already provisioned executable with engines.pnpm so packing and launcher installation can run offline. The initial bootstrap embeds the same installation, verification, atomic pointer and selection code used by registry updates.

The official [pnpm 12.29.0 release](https://github.com/pnpm/pnpm/releases/tag/v12.29.0) provides the pinned Linux glibc and Windows archives for x64 and arm64. The [runtime command](https://pnpm.io/cli/runtime) supplies Node 26.15.0. CI also repeats removal and checks that app files survive.

## Remaining cutover gates

Verify both platform jobs, the approved production dependency closure including optional packages, actual Access authentication, encoded paths and immutable retention at the edge. Keep live publication disabled until these pass. The previously deployed page is unaffected by this source change. Account-wide cost admission, disabled preview routes and all other Cloudflare security requirements still apply. No registry domain, Worker, credentials or deployment are created here.
