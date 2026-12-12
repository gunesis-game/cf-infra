# Plugin architecture (Option A)

Status: **decided** (Option A), design in progress. Registry and scope are decided; implementation validation remains.

All of this is subject to the zero-cost north star in [AGENTS.md](../AGENTS.md).

## Goal

A **kernel** for any Cloudflare application, into which **plugins** are installed. Every plugin honours the same TypeScript interfaces, so the application treats all plugins identically while each plugin has its own concrete implementation.

## Components

| Component | What it is | Installed with |
| --- | --- | --- |
| **Kernel** (`@gunesis-game/cf-kernel`) | **A package.** Provides the Cloudflare entry points (`fetch`, `scheduled`, `queue`, `email`, `tail`, Durable Object / Workflow classes), JWT authentication, plugin composition, the `plugins:sync` tool, and the contract. | app: `pnpm add` (regular dependency) |
| **Contract** (`@gunesis-game/cf-kernel/contract`) | The TypeScript interfaces every plugin must implement. **A subpath export of the kernel package**, versioned with it. | plugins: `peerDependency` on `@gunesis-game/cf-kernel` (type-only imports) |
| **`@gunesis-game/pnpm-plugin-cf-kernel`** | The **only** pnpm plugin (config dependency). Enforces the workspace rules. Owned by us. | app: `pnpm add --config` |
| **Plugin** (e.g. `@gunesis-game/plugin-car`) | **One package** containing the plugin's runtime code **and** its adapter files. | app: `pnpm add` (regular dependency) |
| **App** | A thin pnpm project per deployed Worker: its choice of plugins and the committed `plugins/` folder. No Cloudflare configuration: cf-infra owns that. Little or no code of its own. | created per application |

### The kernel is a package

**Decided:** the kernel is published as a package, not used as a template. Each application is a thin project that depends on it.

- **Updates reach apps by version bump.** A new `@gunesis-game/cf-kernel` version is picked up with `pnpm update`, subject to the same package-age rule and review as any dependency. There is no template drift to merge by hand.
- **The app's Worker entry point is a one-liner** that hands the generated plugin registration to the kernel, for example `export default createApp(plugins)`. All entry-point, authentication and composition logic lives in the kernel package.
- **The sync tool ships in the kernel package** as a `bin`; the app explicitly invokes its reviewed sync script, never automatically in postinstall.
- **Breaking contract changes are a new major version** of `@gunesis-game/cf-kernel`. Plugins declare which majors they support through their peer dependency range.

### cf-infra owns and publishes the kernel

**Decided:** both kernel packages live in **this repository** (cf-infra) and are published by **cf-infra's workflows**:

- `@gunesis-game/cf-kernel`, the kernel;
- `@gunesis-game/pnpm-plugin-cf-kernel`, the pnpm plugin that enforces the workspace rules. (Scoped plugin names must match `@*/pnpm-plugin-*` for pnpm to auto-load the pnpmfile.)

This keeps the top-down flow in one place: the same repository that provisions Cloudflare also defines the capabilities the kernel offers on top of it and the rules apps install under, so none of them can drift apart.

**Layout (planned):** this repository becomes a pnpm workspace.

```
cf-infra/
  pnpm-workspace.yaml
  packages/
    cf-kernel/                # @gunesis-game/cf-kernel: entry points, auth, composition, contract, plugins:sync
    pnpm-plugin-cf-kernel/    # @gunesis-game/pnpm-plugin-cf-kernel: pnpmfile.mjs + workspace rules
  .github/workflows/        # provision, setup, publish, deploy
```

**Released together:** the two packages share one version number and are always published together, so an app's kernel package and its rules plugin always match.

**The rules plugin is a config dependency**, so it can have no dependencies and no lifecycle scripts, and pnpm loads its `pnpmfile.mjs` from `node_modules/.pnpm-config/`, where Node won't strip types. The publish workflow therefore produces its `.js`/`.mjs` files itself; the package's `package.json` has no `prepack` or other scripts.

**Publish workflow (initial implementation):**

1. Runs on Node 26 with an explicitly confirmed manual dispatch from main and a matching coordinated version. Automatic tag publishing is not enabled yet.
2. Installs with a frozen lockfile and the workspace rules.
3. Runs both packages' tests, the kernel's conformance suite, and `pnpm audit`.
4. Strips types into `.js` with `module.stripTypeScriptTypes()` for both packages (a workflow step, not a package script).
5. Refuses to publish a version that already exists. Automated breaking-contract detection is outstanding.
6. Publishes both packages as public npm packages to GitHub Packages (see [Package registry](#package-registry)), using `GITHUB_TOKEN` with `packages: write`. Both publish with the candidate dist-tag; public visibility, compatibility and promotion to latest must be reviewed before apps update. Registry publication is not atomic; a partial failure requires explicit recovery.

Apps then take the new version with `pnpm update`, subject to the package-age rule.

### The kernel owns the contract

The contract (interfaces) is defined, versioned and published **only by the kernel**. Plugin packages never define, copy or extend the interfaces: they import the kernel's contract types and implement them in their adapters. A plugin that needs something the contract doesn't offer gets it through a change to the kernel's contract, not through an interface of its own.

### Capabilities flow top-down: cf-infra → kernel → plugins

**Decided:** plugins know **nothing** about Cloudflare or how they are deployed. Everything flows downwards:

```
cf-infra      provisions what exists in Cloudflare (Worker, KV, D1, R2, Access, routes, DNS, …)
   ↓
kernel        maps what was provisioned to a fixed set of capabilities, and decides
              what plugins are allowed to do today
   ↓
plugins       use only the capabilities the kernel hands them, through the contract
```

Why: if a plugin could name its own Cloudflare resources or Worker settings, it could rely on something cf-infra never provisioned, and the app would break at deploy or at runtime. With a top-down flow, a plugin can only use what already exists.

**Rules for plugins:**

- No Cloudflare- or Wrangler-specific code: no `cloudflare:*` module imports, no `@cloudflare/*` or `wrangler` dependencies, no Worker `env`/bindings, no `ExecutionContext`, no `request.cf`, no Wrangler config.
- No knowledge of Cloudflare entry-point names (`fetch`, `scheduled`, `queue`, `email`, `tail`). Plugins implement the contract's own, platform-neutral hooks; the kernel translates Cloudflare invocations into them.
- Only web-standard APIs (`Request`, `Response`, `URL`, `fetch`, Web Crypto, streams, etc.) and the capabilities the kernel injects.
- A plugin never declares or requests infrastructure. If a plugin needs a capability the kernel doesn't offer, the order of work is: cf-infra provisions it → the kernel adds a capability for it to the contract (new version) → the plugin uses it.

**What the kernel does:**

- Owns the **capability catalogue**: platform-neutral interfaces in the contract (for example a key-value store, a database, a blob store, a clock/scheduler, a logger), each backed by a Cloudflare resource that cf-infra provisions.
- **Injects** capabilities into plugins at startup (dependency injection); plugins never reach for them directly.
- Decides **per plugin** which capabilities it gets (least privilege), and can scope them, for example a key prefix or table set per plugin, so plugins can't read each other's data.
- Enforces usage limits per plugin where it matters for cost, since all plugins share one Worker's quotas.
- `plugins:sync` and the conformance tests **reject** a plugin that breaks these rules (for example a forbidden import or dependency).

### Plugin authors

For now all plugins are written by the repository owner, but **other people may write plugins**. Every rule in this document (contract checks, workspace rules, auditing, authorization) is designed as if plugins come from third parties, so nothing has to be tightened later.

### Why a plugin is one ordinary package

A plugin's runtime code and its adapters must live together in one package. pnpm config dependencies cannot have dependencies, and project code cannot import them by name (only by an undocumented path into `node_modules/.pnpm-config/`). So plugins are ordinary dependencies, and pnpm's plugin mechanism is used only for the kernel rules. Benefits:

- relies only on documented pnpm behaviour;
- plugins may have their own dependencies, which stay visible to `pnpm audit` and the package-age rule;
- no plugin author's code runs at install time.

## Plugin package format

```
@gunesis-game/plugin-car/
  package.json        # includes the "kernelPlugin" field below
  adapters/           # files that implement the contract interfaces
  src/ or dist/       # the plugin's own runtime code
```

`package.json`:

```json
{
  "name": "@gunesis-game/plugin-car",
  "peerDependencies": {
    "@gunesis-game/cf-kernel": "^1.0.0"
  },
  "kernelPlugin": {
    "adapters": "adapters/"
  }
}
```

- Adapters implement the contract interfaces (`import type { ... } from "@gunesis-game/cf-kernel/contract"`) and import the plugin's own code **by package name** (`@gunesis-game/plugin-car/...`), never by relative path into `node_modules`.
- The `@gunesis-game/cf-kernel` peer dependency range is the contract version range the adapters were written against. Being a peer dependency, the plugin always uses the app's single copy of the kernel package and never bundles its own.
- A plugin package contains no infrastructure or deployment information (see [Capabilities flow top-down](#capabilities-flow-top-down-cf-infra--kernel--plugins)).

## Contract v1 (`@gunesis-game/cf-kernel/contract`)

**Decided.** The interfaces below are the contract's first major version. Exact field names may still be refined while implementing, but the structure is decided.

### The adapter's export

The adapter entry (`adapters/index.ts`) default-exports a plain object. It uses no classes or decorators, so it stays strip-only safe:

```ts
import type { Plugin } from "@gunesis-game/cf-kernel/contract";

export default {
  name: "@gunesis-game/plugin-car",       // must equal the package name (checked by plugins:sync)
  contract: 1,                     // contract major; must match the installed kernel
  uses: ["kv", "logger"],          // neutral capability names, never Cloudflare ones
  schedule: "hourly",              // optional: "hourly" | "daily"
  onRequest(request, ctx) { ... }, // optional
  onSchedule(event, ctx) { ... },  // optional
} satisfies Plugin;
```

### Hooks

Hooks are platform-neutral and all optional. The kernel translates Cloudflare invocations into them:

| Hook | Called when (kernel translates from) | Returns |
| --- | --- | --- |
| `onRequest(request, ctx)` | an authenticated HTTP request under the plugin's mount (`fetch`) | `Response` |
| `onSchedule(event, ctx)` | the plugin's `schedule` interval is due (`scheduled`) | `void` |

- `onMessage` (from `queue`) is added in a later minor version, only when a plugin needs it and cf-infra provisions a queue.
- `email` and `tail` are not in v1.
- New optional hooks are minor versions. Changing or removing a hook is a major version.

### Context

Each invocation gets one frozen `ctx` object:

```ts
interface Context {
  identity: Identity;                  // verified by the kernel before the plugin runs
  caps: GrantedCapabilities;           // only the capabilities this plugin was granted, already scoped
  defer(work: Promise<unknown>): void; // neutral name for waitUntil
}
```

### Identity

The identity is a read-only discriminated union, so plugin code cannot confuse the three kinds:

```ts
type Identity =
  | { kind: "user"; subject: string; email: string; groups: readonly string[]; expiresAt: number }
  | { kind: "service"; clientId: string; expiresAt: number }
  | { kind: "system"; trigger: "schedule" };
```

- `user` and `service` come from the verified Access JWT (see [Authentication and authorization](#authentication-and-authorization)); `system` is used for scheduled invocations.
- `groups` is empty when the JWT doesn't carry groups. The kernel doesn't make an extra identity lookup per request to fill it, because that would add a subrequest.

### Request routing: path mounts

**Decided:** there is no middleware chain between plugins.

- The app assigns each plugin a **mount prefix** (for example `/car`).
- The kernel authenticates the request, then sends it to **exactly one** plugin, the one with the longest matching prefix. A request with no matching mount gets `404` from the kernel.
- The plugin receives the request with its mount prefix still in the URL, so its links stay correct, plus `ctx`. Routing inside the plugin is its own business.
- Plugins never see, change or wrap each other's requests. A plugin may deny a request through its identity checks, but never sees another plugin's traffic.

### Capabilities: declared by the plugin, granted by the app

**Decided:** a plugin declares the capabilities it needs in `uses`. The app grants them explicitly:

- The app keeps a grant list, with each plugin's mount and granted capabilities, for example:

  ```json
  {
    "plugins": {
      "@gunesis-game/plugin-car": { "mount": "/car", "grants": ["kv", "logger"] }
    }
  }
  ```

  It contains only neutral names, never Cloudflare configuration. The grant file is `kernel.grants.json` in the application root.
- `plugins:sync` **fails** when a plugin's `uses` contains a capability not in its grants, or one the kernel doesn't offer. When a plugin upgrade asks for a new capability, the owner therefore has to approve it in a reviewed diff.
- `ctx.caps` contains only the granted capabilities. Anything else is absent, not merely forbidden.

**v1 catalogue**, kept small and free-tier only:

| Capability | Backed by (provisioned by cf-infra) | Scoping |
| --- | --- | --- |
| `logger` | console / Workers Logs | every entry tagged with the plugin name |
| `kv` | Workers KV | automatic key prefix per plugin |

Planned for later versions, each added only after cf-infra provisions its resource:

- `blob` (R2, with an automatic object prefix per plugin);
- `db` (D1). Isolating plugins from each other in SQL needs its own design.

**Usage limits:** KV writes are the tightest free-tier limit (counted per day). The kernel counts KV operations per plugin against a budget well under the 50% ceiling. When a plugin goes over its budget, its calls fail with a clear error; no extra quota is ever used.

### Scheduling: one fixed tick

**Decided:**

- cf-infra provisions **one cron trigger** for the Worker (hourly). Cron triggers are Worker configuration, so plugins never choose cron expressions.
- On each tick, the kernel calls `onSchedule` on every plugin whose `schedule` is `"hourly"`, and once a day (on the tick at 00:00 UTC) on plugins whose `schedule` is `"daily"`.
- Plugins run one after another with a `system` identity. One plugin failing doesn't stop the others.

### Errors and validation

- If a plugin throws or rejects, the kernel logs the error with the plugin's name and returns a generic `500`. Details never reach the client, and other plugins are unaffected.
- The runtime validators (`assertPlugin` and the others) are hand-written in the kernel package. The contract adds no dependency (no zod or similar).
- Validators check:
  - `name` and `contract`;
  - that `uses` contains only known capability names;
  - that `schedule` is one of the allowed values;
  - that hooks are functions;
  - that `onSchedule` is present exactly when `schedule` is set.

## Authentication and authorization

**Decided:** the kernel guarantees that **every HTTP request carries a valid JWT issued by Cloudflare Access** before any plugin code runs. Plugins never see an unauthenticated request.

### Existing Google integration

The live Zero Trust account has one existing identity provider, Google (type `google`). Preserve it unchanged. Human-facing applications select only that provider and redirect directly to it. Reusable Allow policies include explicit approved email addresses and require the Google login method. No Everyone, bypass, or inferred membership. Service-token policies are separate and require approval. The Kernel verifies Cloudflare Access JWTs, not Google OAuth tokens.

### Kernel: authentication (mandatory, not overridable)

1. The Worker's routes are protected by a **Cloudflare Access** application. Access signs users in through an OAuth/OIDC identity provider, or accepts service tokens for machine clients, and adds a signed JWT to every request it lets through.
2. The kernel's `fetch` entry point reads the JWT from the **`Cf-Access-Jwt-Assertion`** header, not the `CF_Authorization` cookie, which isn't guaranteed to be forwarded.
3. It verifies the JWT:
   - signature against the team's public keys at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`;
   - `aud` equals the Access application's AUD tag (stored as a Worker variable);
   - `iss` equals the team domain;
   - `exp` / `nbf` are valid.
4. A missing or invalid JWT gets **403** and the request **ends in the kernel**. No plugin is invoked.
5. Cloudflare documents this check as required even behind Access: it protects the Worker if a request reaches it some other way (for example a `workers.dev` route).

Plugins cannot skip, replace or weaken this step; the contract gives them no way to.

### Plugins: authorization (optional, can only restrict)

After verification the kernel **breaks the JWT down** into a typed, read-only, platform-neutral identity object defined by the contract (for example whether the caller is a user or a service, `email`, subject, identity provider, groups where available, expiry) and passes it to plugins with each request. Plugins never see Cloudflare Access specifics.

- A plugin may use the identity to **deny** a request (for example `403` when the user lacks a role the plugin requires).
- A plugin can never turn a request the kernel rejected into an allowed one.
- Plugins receive the **verified claims, not the raw token**, so a plugin can't leak or forward the user's JWT.

### Non-HTTP entry points

`scheduled`, `queue`, `email` and `tail` invocations come from Cloudflare, not a user, so there is no JWT. The kernel translates them into the contract's neutral hooks and passes a distinct **system** identity, so plugin code can never mistake one for an authenticated user.

### Cost

- Cloudflare Access is part of Cloudflare Zero Trust, whose free plan has a user limit: check the current limit and stay within the 50% ceiling.
- The signing keys are fetched with a subrequest. The initial verifier caches imported public keys in memory per isolate for one hour and coalesces refreshes, with a one-minute minimum refresh interval. Cache API integration remains pending the Worker runtime wiring. Invalid or expired keys fail closed. Service identities are denied unless explicitly configured. The runtime must strip Access assertion and service-token headers and the CF_Authorization cookie before forwarding requests to plugins. No additional paid product is used.

## Initial invocation runtime

The Kernel exports `createApp({plugins, grants})`. Its HTTP entry point verifies Access tokens before routing, strips Access credentials and injects only declared and granted capabilities. Scheduled invocations use a frozen system identity, run sequentially, and contain failures. The Worker must supply ACCESS_ISSUER and ACCESS_AUDIENCE. Service identities remain disabled in the Worker runtime pending explicit configuration. Logger is available; any KV grant fails startup until quota-safe provisioning is implemented. Shared-isolate capability checks are not a sandbox for malicious code. Direct global APIs remain available to plugins, so untrusted third-party execution is not yet supported. Cache API integration remains pending.

## Sync: from installed plugins to `plugins/`

The application explicitly runs `pnpm run plugins:sync` after reviewing installed packages. Do not run unreviewed plugin code automatically in postinstall: importing adapters executes their code with the process's privileges. Only trusted reviewed plugins are supported. The initial sync implementation discovers direct production dependencies, accepts stable exact and caret peer ranges, stages output before replacing the owned generated directory, and refuses unmanaged output. Publishing must emit a JavaScript CLI before consumption.

1. Find every direct installed production dependency whose `package.json` has a `kernelPlugin` field.
2. Check its `@gunesis-game/cf-kernel` peer dependency range against the installed kernel version; fail on mismatch.
3. Copy its `adapters/` into `plugins/<name>/`, replacing what was there.
4. Write `plugins/<name>/.plugin.json` with the plugin's name, version and a checksum of the copied files.
5. Delete `plugins/<name>/` folders whose plugin is no longer installed.
6. Check the app's grant list: every installed plugin has a mount, mounts are unique, and each plugin's `uses` is covered by its grants (see [Contract v1](#capabilities-declared-by-the-plugin-granted-by-the-app)).
7. Regenerate the registration file the kernel uses to compose all plugins.

`plugins/` is committed. Upgrading a plugin therefore shows its adapter changes as a normal diff for review.

**Drift check (CI):** run `pnpm run plugins:sync` in a reviewed, secret-free job, then fail if `git status --porcelain -- plugins/` reports changes (including untracked files). This catches hand-edited adapters and adapters that don't match the installed version. Adapters are generated output: never edit them in place.

**Contract check (sync and CI):** there is no type checker (see [Language and runtime](#language-and-runtime)), so the contract is enforced **at runtime by the kernel**:

- The contract is two things, both owned by the kernel: the TypeScript interfaces (for authors to read and for editors) and **runtime validators** for the same shapes (for example `assertPlugin(adapter)`).
- `plugins:sync` imports each copied adapter with Node and runs the validators; a non-conforming plugin fails the sync, so it fails synchronization and CI, not production.
- The kernel package ships a **conformance test suite** (`node:test`) that every plugin runs in its own CI, and that the app runs over all installed plugins.
- The kernel's composition code runs the same validators when the Worker starts, as a last line of defence.

## Language and runtime

- **pnpm 12 only, without exception.** Use pnpm and its own toolchain for all package-management operations, locally, in CI, scripts, workflows, releases, and deployment: installation, dependency management, execution, auditing, packing and publishing.
- **Never use npm or its associated tooling**, including `npm`, `npx`, `npm exec`, `npm ci`, `npm install`, `npm run`, or `npm publish`, even for bootstrapping pnpm or as a temporary fallback. Do not use alternative package managers either. Bootstrap pnpm using a pnpm-native standalone distribution or the official pnpm setup action, without invoking npm. Use `pnpm exec`, `pnpm dlx` (subject to dependency security rules), `pnpm run`, `pnpm audit`, `pnpm pack` and `pnpm publish` as appropriate.
- Commit only pnpm lockfiles; reject npm lockfiles and npm/npx command usage in project scripts and workflows. Pin the pnpm version and enforce this rule in CI and the workspace rules.
- The npm-compatible package format, registry protocol, `.npmrc` configuration and external packages hosted on npmjs are not npm tooling and remain permitted. Native Node.js execution and built-in APIs remain permitted under the runtime rules.

**Strict rules, no exceptions:**

- **Node.js 26 only.** Every package (kernel, plugins, apps) and every CI job uses Node.js 26 and nothing else. Pin it with `"engines": { "node": ">=26 <27" }`, a `.node-version` file, and `node-version: 26` in GitHub Actions. Check pnpm 12's runtime-pinning settings (for example `devEngines.runtime`) and use them if they fit.
- **Native TypeScript only.** Code is TypeScript that Node.js 26 runs directly through its built-in **type stripping** (stable since Node 25.2, on by default, no flags).
- **No `typescript` dependency**, and no other compiler or transpiler (`tsc`, `tsx`, `ts-node`, Babel, etc.) as a dependency of any package.

**What that means for code (Node 26 strip-only mode):**

- Only **erasable** TypeScript syntax. Not allowed: `enum`, `namespace` with runtime code, constructor parameter properties, `import x = require()` / import aliases, decorators, `.tsx`/JSX. (`--experimental-transform-types` was removed in Node 26.)
- Type-only imports must say so: `import type { X }` or `import { f, type X }`. Otherwise they fail at runtime.
- Relative imports include the extension: `import { f } from "./f.ts"`.
- `tsconfig.json` is ignored by Node: no `paths` aliases, no down-levelling. A `tsconfig.json` may exist purely for editors, with `erasableSyntaxOnly` and `verbatimModuleSyntax` on, but nothing depends on it.
- Use `"type": "module"` (ESM) in every `package.json`.
- **Node does no type checking.** Types document the contract; enforcement is the runtime validators and conformance tests above.

**Publishing (Node won't strip `.ts` inside `node_modules`):**

Node refuses to run TypeScript files under a `node_modules` path, so a package that is installed and then run by Node (the kernel package and its `plugins:sync` tool, and any plugin code that adapters import) must ship JavaScript. The permanent package preparation script produces it with Node 26's own `module.stripTypeScriptTypes()`, rewriting relative `.ts` import specifiers to `.js`; the `.ts` sources ship alongside for reading. No extra dependency is needed.

- Risk: `module.stripTypeScriptTypes()` is "Release candidate" (stability 1.2), not stable, and its output may differ between Node versions. Pinning Node 26 contains this; re-test on every Node 26.x update.
- Code that never runs from `node_modules` (the app's own files, and the adapters copied into `plugins/`) stays `.ts` and runs directly.

## Workspace rules (`@gunesis-game/pnpm-plugin-cf-kernel`)

- Minimum package age before a new version can be installed.
  - **Decided exemption:** `@gunesis-game/*` is exempt, so apps pick up new kernel releases without waiting. Only the repository owner publishes under `@gunesis-game`; third-party plugins publish under their own scope and stay subject to the age rule.
- Allowlist of dependencies permitted to run build scripts.
- Trust/provenance checks where pnpm supports them.
- Continuous auditing: `pnpm audit` in CI on every change and on a schedule.

Exact pnpm 12 setting names must be checked against the current docs before implementing.

## Runtime and cost

- **Decided: single Worker.** Each app's kernel and all its installed plugins bundle into **one Worker**. Plugins never run as separate Workers or behind service bindings.
- Workers cannot load code dynamically, so plugins are composed **at build time**. One request is one invocation, with no Worker-to-Worker calls. This is also the cheapest layout.
- Consequence: all plugins share the Worker's limits (bundle size, CPU time per request, subrequests) and its resources. The kernel accounts for and limits each plugin's share.
- cf-infra provisions the Worker's resources and owns its configuration (bindings, routes, Access). Neither the app nor any plugin carries Cloudflare configuration.

## Build and deploy: Cloudflare API only

**Decided:** cf-infra builds and uploads the Worker using **only the Cloudflare API**. **No Wrangler** anywhere: not in cf-infra, the kernel, apps or plugins.

- **Build:** a cf-infra workflow (Node 26) installs the app, runs `plugins:sync` and the contract checks, then turns the app's `.ts` files into JavaScript with Node's own `module.stripTypeScriptTypes()` (as in [Publishing](#language-and-runtime)). The installed kernel and plugin packages already ship `.js`.
- **Upload:** the workflow uploads the resulting ES modules to the Workers script upload endpoint as one multipart request, with metadata naming the main module and the bindings cf-infra provisioned. The Workers API accepts multiple modules, so no bundler is needed if every import resolves to an uploaded module.
- Initial deployment transport accepts prepared native JS modules with worker.js as entrypoint, requires a pre-existing Google-only Access application and reusable policy, and sets the Access issuer and audience from Cloudflare. It disables workers.dev and preview URLs and reconciles one hourly cron. Initial module preparation and manual staged deploy workflow are implemented for reviewed repository-local apps. Module preparation supports relative TypeScript files and the two kernel runtime exports using one-line static imports; arbitrary package imports, dynamic imports, general JavaScript parsing, external app repositories, and custom-domain attachment remain outstanding. The restricted graph is not a sandbox or a general bundler. The transport currently caps modules at 100 and estimated compressed code at 1.5 MB; this is a conservative local guard, not a guarantee of Cloudflare's actual measured compressed size. No live deployment is authorized yet.

## Package registry

**Decided:** use public GitHub Packages under the existing `gunesis-game` organisation, with scope `@gunesis-game` and registry `https://npm.pkg.github.com`. No new organisation or Cloudflare-hosted registry is required. Public packages must remain free to store and distribute.

The publishing workflow uses `GITHUB_TOKEN` with `contents: read` and `packages: write`. Ensure the packages are linked to this repository and set to public visibility. Consumers need authentication even for public npm packages: use an authorized `GITHUB_TOKEN` in CI (grant package access to consuming repositories where needed), or a classic PAT with `read:packages` locally. Never commit credentials.

**Consumption:** use the organisation-specific registry endpoint for metadata resolution. The temporary [registry validation run](https://github.com/gunesis-game/cf-infra/actions/runs/48843559760) confirmed HTTP 200 with valid metadata and integrity information for `lodash`, `is-number` and `@babel/core`; the standard endpoint returned 404 for all three. External tarballs point to `registry.npmjs.org`, so this is a metadata proxy, not a full download proxy. Internal package consumption and pnpm integration remain normal implementation tests. Keep `https://npm.pkg.github.com` as the publishing endpoint. The temporary validation workflow is removed after recording this conclusion, per [mandatory cleanup rules](../AGENTS.md#temporary-work-and-cleanup-mandatory).

App `.npmrc`:

```ini
registry=https://npm.pkg.github.com/gunesis-game/
```

Place `//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}` in a trusted user-level auth file, never the repository `.npmrc`. CI creates this file in the runner temporary directory and selects it with `PNPM_CONFIG_NPMRC_AUTH_FILE`. pnpm ignores environment-variable credentials in repository-controlled configuration.

## Open questions

No formal architecture decisions remain open. Implementation validation and configuration details described above remain outstanding.
### Protected custom domains

A separate manually confirmed workflow attaches a non-apex hostname in an existing active account-owned zone after validating the Google-only Access policy, Worker ownership, issuer/audience bindings, disabled workers.dev and previews, and absence of conflicting DNS records. Matching attachments are no-ops. No zone purchases or new paid features are requested. Live validation and aggregate quota checks remain outstanding.

### KV quota enforcement implementation status

The initial scoped KV adapter requires an atomic reservation interface before every backend operation, uses plugin-specific prefixes and limits values to 16 KiB. It is not wired into the runtime yet. KV remains disabled until a shared account-level coordinator, storage quota accounting, monthly Paid-plan included usage protection, and deployment preflight are implemented. Failed backend calls do not refund reservations. The coordinator itself consumes resources, so per-isolate counters or an unbounded coordination endpoint are not acceptable. See https://developers.cloudflare.com/kv/platform/pricing/ and https://developers.cloudflare.com/durable-objects/platform/pricing/ for current limits. No namespace is created until those conditions are satisfied.

The quota accounting core (`quota.ts`) now requires a serializable durable transaction adapter. Each reservation charges daily and monthly account and plugin counters together, rejects unknown plugins and overallocated configurations, and fails on backward clock movement or inconsistent stored totals. The tests use an in-memory serialized store only; it is not a production coordinator. Monthly limits are explicit operator allocations, not automatically derived from the paid plan. Durable Object integration, coordinator request limits, storage usage, and account-wide consumption outside this kernel remain unresolved. KV remains disabled.

### Durable Object persistence adapter

The SQLite adapter uses transactionSync for a single bounded state row and awaits storage.sync before granting a reservation. Denied reservations do not rewrite state. The private RPC client selects one deterministic account coordinator; all future app bindings must target the same namespace and object, with globally unique allocation names. The class intentionally refuses missing state: a separate explicitly authorized initial provisioning step must create the quota_state table and its id=1 row with payload 'null' exactly once. Never silently reset or recreate that row. The class is not yet exported or deployed, and no migration is active. Tests use a mocked storage interface; actual Cloudflare durability and migration integration remain unverified. A single account coordination atom is appropriate for the low-volume budget but must not handle unrestricted attempts. The documented SQLite Free allowance is 5 million rows read and 100,000 rows written per day, with 5 GB total storage; the 50% ceilings are 2.5 million, 50,000 and 2.5 GB respectively. Paid-plan request/duration limits and storage charges also apply. See https://developers.cloudflare.com/durable-objects/platform/pricing/ and https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/. No runtime enablement until bounded attempt admission, account-wide allocations, storage accounting and migration/provisioning are resolved.

### Conservative storage and admission controls

An optional storage ledger now reserves 16,896 bytes (maximum value plus key) for every authorized write, permanently across day/month resets. Deletes, failed writes and overwrites do not refund storage. The initial local account allocation ceiling is 500,000,000 bytes, with explicit per-plugin allocations. This measures conservative logical key/value bytes, not verified provider metadata overhead or usage outside the kernel; only an empty exclusively managed namespace can use this initial ledger. Missing existing ledger state fails closed. A separate invocation-local wrapper permits at most four reservation RPC attempts, including denied and failed attempts; it must be instantiated once per invocation when runtime wiring occurs. This wrapper cannot bound aggregate incoming invocations, Durable Object request or duration charges, or external account consumption. Global admission remains unresolved; do not enable KV or deploy the coordinator on the assumption these local guards guarantee zero additional cost.

### Initial plugin conformance checks

Sync now checks direct plugin manifest dependency names and copied adapter imports before importing the adapter. Contract imports must be type-only; adapter runtime imports may reference copied relative files or the plugin's own package. Forbidden platform dependencies, runtime kernel imports, unrelated package imports, and common dynamic loading patterns are rejected. These checks are deliberately restricted source-pattern checks, not a full parser, transitive dependency audit, or sandbox. They do not inspect the plugin's own packaged runtime graph yet; module preparation still rejects arbitrary package imports. Trusted review is mandatory. A standalone published conformance entry point remains outstanding.

The standalone `cf-plugin-check` binary checks the prepared package manifest, adapters, explicit ESM exports under dist/, and all dist JavaScript imports against the packaged files and declared dependencies. The optional `--execute-reviewed` flag additionally imports and validates the adapter default export. Sync invokes the same static package check before staging adapters. No arbitrary dependency graph deployment support or security sandbox is implied.

### Consumer bootstrap policy

Before installing the policy plugin, set `bootConfig.minimumReleaseAge: 10080`, `bootConfig.minimumReleaseAgeExclude: ['@gunesis-game/*']`, and `bootConfig.minimumReleaseAgeStrict: true` in `pnpm-workspace.yaml`. Config dependencies install before their hooks run. Use `pnpm add --config --save-exact @gunesis-game/pnpm-plugin-cf-kernel@1.0.0` and commit the exact declaration and pnpm-generated boot lockfile integrity. Do not globally disable the release-age policy.
