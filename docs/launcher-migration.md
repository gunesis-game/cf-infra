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
