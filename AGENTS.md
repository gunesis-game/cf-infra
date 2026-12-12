# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Copilot, etc.) working in this repository.

## North star: zero cost, far below quotas

**Every solution MUST add zero cost on Cloudflare and stay WAY below the free-tier limits.** This comes before every other concern in this file: features, convenience, performance and elegance are all secondary to it.

- **Applies to everything:** research, design, development, workflows and deployments. When comparing options, cost and quota usage are the first criteria, not an afterthought.
- **Free tier first:** design for the free tiers of Workers, R2, D1, KV, etc. A free-tier solution always wins over one that needs a paid feature, even if it is less convenient.
- **Stay far from limits:** treat **50% of any limit** (requests, CPU time, storage, reads/writes, operations, builds) as the working ceiling. Design so normal use sits well below that.
- **Check current limits:** read the live Cloudflare docs for limits and pricing before relying on a product; don't rely on remembered numbers. State the relevant limits and your estimated usage when proposing a design.
- **Reduce usage by design:** cache aggressively (Cache API, CDN caching, `Cache-Control`), serve static content rather than computing it, batch writes, avoid polling and cron jobs that run more often than needed, and keep workflows from making unnecessary API calls or deployments.
- **No new billing:** never enable anything that adds charges beyond the existing subscription (other paid plans, usage-based add-ons, billing settings), even if it seems small.

### Workers Paid subscription (last resort)

The account has the **Workers Paid plan ($5 USD/month)**. Its paid-only features and included usage are a **last resort**, not a default:

- Use a Workers Paid feature or allowance **only when every free-tier option has been exhausted** and there is a good, documented reason. In the proposal, name the feature, list the free-tier options tried or considered, and explain why each one fails.
- Usage must stay **within the plan's included amounts**, under the same 50% ceiling. Anything beyond the included usage is billed automatically (the paid plan has no free-tier hard stop), so it counts as a new cost and needs authorization (see below).
- Products billed separately from the $5 subscription (for example Containers beyond its included usage, Argo, Load Balancing, paid Access seats) are new costs and need authorization.
- Never assume the subscription will continue: prefer designs that would still work if the account went back to the Free plan.

### Cost admission (mandatory)

Before activating usage-generating resources, establish enforceable account-wide daily and billing-period ceilings, including external workloads. An inventory or analytics snapshot, per-invocation guard, or product spending policy does not prove the 50% usage ceiling. Existing billing spending policies may be inspected read-only, never modified without explicit owner authorization. Keep live deployment and domain attachment disabled until admission is established. The live command entrypoints and shared Worker API mutation client must also fail closed; never introduce a confirmation flag or estimated-usage override.

### Exceptions require authorization

An exception is allowed **only when the repository owner explicitly authorizes it** for that specific cost or quota. Before asking, state:

1. what would cost money or approach a limit, and which product/feature it is;
2. the expected cost (or quota usage vs. the limit);
3. the zero-cost alternatives considered and why they don't work.

Do not proceed until authorization is given. Record approved exceptions in this file under **Approved exceptions** so they aren't re-litigated.

### Approved exceptions

None.

## Language and runtime (strict)

- **pnpm 12 only, without exception.** Use pnpm and its own toolchain for all package-management operations, locally, in CI, scripts, workflows, releases, and deployment: installation, dependency management, execution, auditing, packing and publishing.
- **Never use npm or its associated tooling**, including `npm`, `npx`, `npm exec`, `npm ci`, `npm install`, `npm run`, or `npm publish`, even for bootstrapping pnpm or as a temporary fallback. Do not use alternative package managers either. Bootstrap pnpm using a pnpm-native standalone distribution or the official pnpm setup action, without invoking npm. Use `pnpm exec`, `pnpm dlx` (subject to dependency security rules), `pnpm run`, `pnpm audit`, `pnpm pack` and `pnpm publish` as appropriate.
- Commit only pnpm lockfiles; reject npm lockfiles and npm/npx command usage in project scripts and workflows. Pin the pnpm version and enforce this rule in CI and the workspace rules.
- The npm-compatible package format, registry protocol, `.npmrc` configuration and external packages hosted on npmjs are not npm tooling and remain permitted. Native Node.js execution and built-in APIs remain permitted under the runtime rules.

- **Node.js 26 only**, everywhere: packages, scripts and every GitHub Actions job (`node-version: 26`). No other Node version.
- **Native TypeScript only:** code runs through Node 26's built-in type stripping. **Never add `typescript`** or any other compiler/transpiler (`tsc`, `tsx`, `ts-node`, Babel, etc.) as a dependency.
- Erasable syntax only: no `enum`, runtime `namespace`, parameter properties, `import =` aliases, decorators or `.tsx`. Use `import type` for types and `.ts` extensions in relative imports. ESM (`"type": "module"`).
- Node does no type checking, so contracts are enforced with runtime validators and tests.

Details: [docs/plugin-architecture.md](docs/plugin-architecture.md#language-and-runtime).

## Project overview

`cf-infra` provisions, configures and deploys Cloudflare resources using **GitHub Actions workflows** that call the **Cloudflare API** directly. It also **owns the kernel packages** (`@gunesis-game/cf-kernel`, the kernel, and `@gunesis-game/pnpm-plugin-cf-kernel`, its workspace-rules pnpm plugin) and publishes them together from its workflows.

Typical responsibilities of the workflows:

- **Provision** – create Cloudflare resources (zones, DNS records, Workers, KV namespaces, D1 databases, R2 buckets, Pages projects, etc.).
- **Setup** – configure those resources (settings, routes, bindings, rules, access policies).
- **Publish** – check, test and publish the kernel packages.
- **Deploy** – build apps and upload them to the provisioned resources.

The kernel packages' source lives in this repository (see [docs/plugin-architecture.md](docs/plugin-architecture.md#cf-infra-owns-and-publishes-the-kernel)). Keep it in step with what the workflows provision: a capability the kernel offers must be backed by a resource cf-infra provisions.

The Cloudflare applications deployed this way follow the plugin architecture in [docs/plugin-architecture.md](docs/plugin-architecture.md): the kernel (`@gunesis-game/cf-kernel`) plus plugins that are single ordinary packages, synced in by the kernel's `plugins:sync`, with workspace rules enforced by `@gunesis-game/pnpm-plugin-cf-kernel`. Follow it when working on the kernel, plugins or their deployment.

**Everything flows top-down: cf-infra → kernel → plugins.** cf-infra provisions and configures Cloudflare; the kernel turns what was provisioned into platform-neutral capabilities and decides what each plugin may use; plugins know nothing about Cloudflare or Wrangler and use only what the kernel injects. Never let a plugin declare or depend on Cloudflare resources, bindings or configuration.

The contract (v1) is in [docs/plugin-architecture.md](docs/plugin-architecture.md#contract-v1-gunesis-gamecf-kernelcontract):
- **Hooks:** plugins implement neutral hooks (`onRequest`, `onSchedule`).
- **Routing:** each plugin gets its own path mount, and there is no middleware chain.
- **Capabilities:** plugins declare the capabilities they need in `uses`, and the app must grant them explicitly.
- **Scheduling:** cf-infra provisions one hourly cron tick, and plugins only choose `"hourly"` or `"daily"`.
- **Adding to the catalogue:** a new capability is added only after cf-infra provisions the resource behind it.

## Package registry

Publish the kernel packages together as public npm packages under the existing `gunesis-game` GitHub organisation, using `https://npm.pkg.github.com` and the `@gunesis-game` scope. Use `GITHUB_TOKEN` with `packages: write` for publishing from this repository. Consumers must authenticate to GitHub Packages, even for public npm packages; use an appropriately authorized `GITHUB_TOKEN` in CI or a classic PAT with `read:packages` locally. Keep credentials out of committed configuration. Use the organisation-specific registry endpoint `https://npm.pkg.github.com/gunesis-game/` for package consumption: external package metadata is proxied by GitHub, while external tarball URLs point directly to npmjs. Keep the standard endpoint for publishing. Public package storage and distribution must remain free; do not introduce a new organisation or a Cloudflare registry.

## Zero Trust (mandatory)

- Preserve the existing Google identity provider (type `google`). Discover it by name and type using the Access API; fail if missing or ambiguous. Never create, replace, disable, or modify it.
- Human Access applications must allow only this provider. Reusable Allow policies must require its login method and explicitly include authorized email identities. Never use Everyone or bypass policies.
- Do not infer authorized email addresses from repository ownership or account metadata. Require explicit membership supplied by the owner. Machine access requires a separately approved service-token policy.
- Access policy and application setup must be idempotent, default-deny, and use only reusable policy references. Do not overwrite unmanaged existing policies or applications.

## Authentication and secrets

- The Cloudflare API token is stored as the GitHub Actions secret **`CF_INFRA_TOKEN`**.
- In the Cloudflare dashboard this token is named **`cf-infra`** (an account API token, under Manage Account → Account API Tokens).
- Use it in workflows as `${{ secrets.CF_INFRA_TOKEN }}`, sent as `Authorization: Bearer <token>` to `https://api.cloudflare.com/client/v4/`.
- If a workflow needs a permission the token does not have, say which permission is missing; changing the token's scopes is done by a human in the Cloudflare dashboard.

### Secret-handling rules

- Never hard-code the token or any other credential in workflows, scripts, docs or commit messages.
- Never `echo`/print the token or full API responses that might contain secrets; mask any derived sensitive values with `::add-mask::`.
- Never commit `.env` files or other local credential files.

## Workflow conventions

- Workflows live in `.github/workflows/*.yml`, one concern per workflow (e.g. `provision-*.yml`, `setup-*.yml`, `deploy-*.yml`).
- Prefer `workflow_dispatch` (with typed `inputs`) for provisioning and setup; deploy workflows may also trigger on `push` to `main`.
- Make every step **idempotent**: look the resource up first (GET/list), create it only if missing, update it only if it differs. Re-running a workflow must be safe.
- Check API results: Cloudflare responses carry `"success": true|false` and an `errors` array. Fail the step (`exit 1`) when `success` is not `true`, printing only the `errors`/`messages`, never headers.
- **Cloudflare API only:** every provisioning, setup, build and deploy step calls the Cloudflare API directly (`curl --fail-with-body -sS` plus `jq`, or Node 26 scripts). **Never use Wrangler** (no `wrangler` package, no `cloudflare/wrangler-action`), including for Workers deploys.
- Pin third-party actions to a version tag or SHA.
- Keep the Cloudflare account ID and other non-secret identifiers in workflow `env:` or repository **variables** (`vars.*`), not in secrets.
- Set the least `permissions:` the workflow needs (usually `contents: read`).
- Use `concurrency:` groups on deploy workflows so two deploys of the same target can't run at once.
- Destructive operations (deleting zones, records, buckets, databases) need an explicit `workflow_dispatch` input to confirm and should never run on `push`.

## Temporary work and cleanup (mandatory)

- Do not create proofs of concept or validation workflows for functionality already established by official documentation. Consult the documentation and implement directly; investigate experimentally only when behaviour is undocumented or genuinely ambiguous.
- **All temporary work MUST be cleaned up as soon as a conclusion is reached**, whether the experiment succeeds, fails or is abandoned. Cleanup is part of completing the task, not a separate optional follow-up.
- Remove temporary POCs, workflows, scripts, test fixtures, branches, generated files, deployments, resources, credentials and configuration created solely for the experiment. Track what was created and verify cleanup; preserve existing or shared resources, and follow the explicit authorization and confirmation rules for destructive operations.
- Record the conclusion and relevant evidence in the permanent project documentation before removing temporary work. Keep normal production tests, conformance tests and operational workflows; do not confuse these with temporary experiments.
- If anything cannot be cleaned up safely or due to missing permissions, explicitly report the remaining items and required action. Never claim cleanup is complete while temporary items remain.

## Making changes

- Look up endpoints in the Cloudflare API docs (https://developers.cloudflare.com/api/) rather than guessing paths or payloads.
- Validate workflow YAML (e.g. with `actionlint`) before committing when it is available.
- Keep `README.md` up to date with the list of workflows, their inputs and what they create.
