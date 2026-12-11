# Plugin architecture (Option A)

Status: **decided** (Option A), design in progress. Open questions are listed at the end.

All of this is subject to the zero-cost north star in [AGENTS.md](../AGENTS.md).

## Goal

A **base setup** for any Cloudflare application, into which **plugins** are installed. Every plugin honours the same TypeScript interfaces, so the application treats all plugins identically while each plugin has its own concrete implementation.

## Components

| Component | What it is | Installed with |
| --- | --- | --- |
| **Base app** (`@scope/cf-base`) | **A package.** Provides the Cloudflare entry points (`fetch`, `scheduled`, `queue`, `email`, `tail`, Durable Object / Workflow classes), JWT authentication, plugin composition, the `plugins:sync` tool, and the contract. | app: `pnpm add` (regular dependency) |
| **Contract** (`@scope/cf-base/contract`) | The TypeScript interfaces every plugin must implement. **A subpath export of the base app package**, versioned with it. | plugins: `peerDependency` on `@scope/cf-base` (type-only imports) |
| **`pnpm-plugin-cf-base`** | The **only** pnpm plugin (config dependency). Enforces the workspace rules. Owned by us. | app: `pnpm add --config` |
| **Plugin** (e.g. `@scope/plugin-car`) | **One package** containing the plugin's runtime code **and** its adapter files. | app: `pnpm add` (regular dependency) |
| **App** | A thin pnpm project per deployed Worker: its choice of plugins and the committed `plugins/` folder. No Cloudflare configuration: cf-infra owns that. Little or no code of its own. | created per application |

### The base app is a package

**Decided:** the base app is published as a package, not used as a template. Each application is a thin project that depends on it.

- **Updates reach apps by version bump.** A new `@scope/cf-base` version is picked up with `pnpm update`, subject to the same package-age rule and review as any dependency. There is no template drift to merge by hand.
- **The app's Worker entry point is a one-liner** that hands the generated plugin registration to the base app, for example `export default createApp(plugins)`. All entry-point, authentication and composition logic lives in the base package.
- **The sync tool ships in the base package** as a `bin`; the app's own `postinstall` script calls it. (This is the app's root script, not a dependency's lifecycle script, so it doesn't need the build-script allowlist.)
- **Breaking contract changes are a new major version** of `@scope/cf-base`. Plugins declare which majors they support through their peer dependency range.

### The base app owns the contract

The contract (interfaces) is defined, versioned and published **only by the base app**. Plugin packages never define, copy or extend the interfaces: they import the base app's contract types and implement them in their adapters. A plugin that needs something the contract doesn't offer gets it through a change to the base app's contract, not through an interface of its own.

### Capabilities flow top-down: cf-infra → base app → plugins

**Decided:** plugins know **nothing** about Cloudflare or how they are deployed. Everything flows downwards:

```
cf-infra      provisions what exists in Cloudflare (Worker, KV, D1, R2, Access, routes, DNS, …)
   ↓
base app      maps what was provisioned to a fixed set of capabilities, and decides
              what plugins are allowed to do today
   ↓
plugins       use only the capabilities the base app hands them, through the contract
```

Why: if a plugin could name its own Cloudflare resources or Worker settings, it could rely on something cf-infra never provisioned, and the app would break at deploy or at runtime. With a top-down flow, a plugin can only use what already exists.

**Rules for plugins:**

- No Cloudflare- or Wrangler-specific code: no `cloudflare:*` module imports, no `@cloudflare/*` or `wrangler` dependencies, no Worker `env`/bindings, no `ExecutionContext`, no `request.cf`, no Wrangler config.
- No knowledge of Cloudflare entry-point names (`fetch`, `scheduled`, `queue`, `email`, `tail`). Plugins implement the contract's own, platform-neutral hooks; the base app translates Cloudflare invocations into them.
- Only web-standard APIs (`Request`, `Response`, `URL`, `fetch`, Web Crypto, streams, etc.) and the capabilities the base app injects.
- A plugin never declares or requests infrastructure. If a plugin needs a capability the base app doesn't offer, the order of work is: cf-infra provisions it → the base app adds a capability for it to the contract (new version) → the plugin uses it.

**What the base app does:**

- Owns the **capability catalogue**: platform-neutral interfaces in the contract (for example a key-value store, a database, a blob store, a clock/scheduler, a logger), each backed by a Cloudflare resource that cf-infra provisions.
- **Injects** capabilities into plugins at startup (dependency injection); plugins never reach for them directly.
- Decides **per plugin** which capabilities it gets (least privilege), and can scope them, for example a key prefix or table set per plugin, so plugins can't read each other's data.
- Enforces usage limits per plugin where it matters for cost, since all plugins share one Worker's quotas.
- `plugins:sync` and the conformance tests **reject** a plugin that breaks these rules (for example a forbidden import or dependency).

### Plugin authors

For now all plugins are written by the repository owner, but **other people may write plugins**. Every rule in this document (contract checks, workspace rules, auditing, authorization) is designed as if plugins come from third parties, so nothing has to be tightened later.

### Why a plugin is one ordinary package

A plugin's runtime code and its adapters must live together in one package. pnpm config dependencies cannot have dependencies, and project code cannot import them by name (only by an undocumented path into `node_modules/.pnpm-config/`). So plugins are ordinary dependencies, and pnpm's plugin mechanism is used only for the base rules. Benefits:

- relies only on documented pnpm behaviour;
- plugins may have their own dependencies, which stay visible to `pnpm audit` and the package-age rule;
- no plugin author's code runs at install time.

## Plugin package format

```
@scope/plugin-car/
  package.json        # includes the "basePlugin" field below
  adapters/           # files that implement the contract interfaces
  src/ or dist/       # the plugin's own runtime code
```

`package.json`:

```json
{
  "name": "@scope/plugin-car",
  "peerDependencies": {
    "@scope/cf-base": "^1.0.0"
  },
  "basePlugin": {
    "adapters": "adapters/"
  }
}
```

- Adapters implement the contract interfaces (`import type { ... } from "@scope/cf-base/contract"`) and import the plugin's own code **by package name** (`@scope/plugin-car/...`), never by relative path into `node_modules`.
- The `@scope/cf-base` peer dependency range is the contract version range the adapters were written against. Being a peer dependency, the plugin always uses the app's single copy of the base package and never bundles its own.
- A plugin package contains no infrastructure or deployment information (see [Capabilities flow top-down](#capabilities-flow-top-down-cf-infra--base-app--plugins)).

## Authentication and authorization

**Decided:** the base app guarantees that **every HTTP request carries a valid JWT issued by Cloudflare Access** before any plugin code runs. Plugins never see an unauthenticated request.

### Base app: authentication (mandatory, not overridable)

1. The Worker's routes are protected by a **Cloudflare Access** application. Access signs users in through an OAuth/OIDC identity provider, or accepts service tokens for machine clients, and adds a signed JWT to every request it lets through.
2. The base app's `fetch` entry point reads the JWT from the **`Cf-Access-Jwt-Assertion`** header, not the `CF_Authorization` cookie, which isn't guaranteed to be forwarded.
3. It verifies the JWT:
   - signature against the team's public keys at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`;
   - `aud` equals the Access application's AUD tag (stored as a Worker variable);
   - `iss` equals the team domain;
   - `exp` / `nbf` are valid.
4. A missing or invalid JWT gets **403** and the request **ends in the base app**. No plugin is invoked.
5. Cloudflare documents this check as required even behind Access: it protects the Worker if a request reaches it some other way (for example a `workers.dev` route).

Plugins cannot skip, replace or weaken this step; the contract gives them no way to.

### Plugins: authorization (optional, can only restrict)

After verification the base app **breaks the JWT down** into a typed, read-only, platform-neutral identity object defined by the contract (for example whether the caller is a user or a service, `email`, subject, identity provider, groups where available, expiry) and passes it to plugins with each request. Plugins never see Cloudflare Access specifics.

- A plugin may use the identity to **deny** a request (for example `403` when the user lacks a role the plugin requires).
- A plugin can never turn a request the base app rejected into an allowed one.
- Plugins receive the **verified claims, not the raw token**, so a plugin can't leak or forward the user's JWT.

### Non-HTTP entry points

`scheduled`, `queue`, `email` and `tail` invocations come from Cloudflare, not a user, so there is no JWT. The base app translates them into the contract's neutral hooks and passes a distinct **system** identity, so plugin code can never mistake one for an authenticated user.

### Cost

- Cloudflare Access is part of Cloudflare Zero Trust, whose free plan has a user limit: check the current limit and stay within the 50% ceiling.
- The signing keys are fetched with a subrequest. Cache them (in memory per isolate and with the Cache API) so verification doesn't add a subrequest to most requests.

## Sync: from installed plugins to `plugins/`

The base app's `postinstall` script runs `plugins:sync`:

1. Find every installed dependency whose `package.json` has a `basePlugin` field.
2. Check its `@scope/cf-base` peer dependency range against the installed base version; fail on mismatch.
3. Copy its `adapters/` into `plugins/<name>/`, replacing what was there.
4. Write `plugins/<name>/.plugin.json` with the plugin's name, version and a checksum of the copied files.
5. Delete `plugins/<name>/` folders whose plugin is no longer installed.
6. Regenerate the registration file the base app uses to compose all plugins.

`plugins/` is committed. Upgrading a plugin therefore shows its adapter changes as a normal diff for review.

**Drift check (CI):** run `plugins:sync`, then fail if `git diff --exit-code plugins/` reports changes. This catches hand-edited adapters and adapters that don't match the installed version. Adapters are generated output: never edit them in place.

**Contract check (sync and CI):** there is no type checker (see [Language and runtime](#language-and-runtime)), so the contract is enforced **at runtime by the base app**:

- The contract is two things, both owned by the base app: the TypeScript interfaces (for authors to read and for editors) and **runtime validators** for the same shapes (for example `assertPlugin(adapter)`).
- `plugins:sync` imports each copied adapter with Node and runs the validators; a non-conforming plugin fails the sync, so it fails install and CI, not production.
- The base package ships a **conformance test suite** (`node:test`) that every plugin runs in its own CI, and that the app runs over all installed plugins.
- The base app's composition code runs the same validators when the Worker starts, as a last line of defence.

## Language and runtime

**Strict rules, no exceptions:**

- **Node.js 26 only.** Every package (base, plugins, apps) and every CI job uses Node.js 26 and nothing else. Pin it with `"engines": { "node": ">=26 <27" }`, a `.node-version` file, and `node-version: 26` in GitHub Actions. Check pnpm 12's runtime-pinning settings (for example `devEngines.runtime`) and use them if they fit.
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

Node refuses to run TypeScript files under a `node_modules` path, so a package that is installed and then run by Node (the base package and its `plugins:sync` tool, and any plugin code that adapters import) must ship JavaScript. Each package's `prepack` step produces it with Node 26's own `module.stripTypeScriptTypes()`, rewriting relative `.ts` import specifiers to `.js`; the `.ts` sources ship alongside for reading. No extra dependency is needed.

- Risk: `module.stripTypeScriptTypes()` is "Release candidate" (stability 1.2), not stable, and its output may differ between Node versions. Pinning Node 26 contains this; re-test on every Node 26.x update.
- Code that never runs from `node_modules` (the app's own files, and the adapters copied into `plugins/`) stays `.ts` and runs directly.

## Workspace rules (`pnpm-plugin-cf-base`)

- Minimum package age before a new version can be installed.
- Allowlist of dependencies permitted to run build scripts.
- Trust/provenance checks where pnpm supports them.
- Continuous auditing: `pnpm audit` in CI on every change and on a schedule.

Exact pnpm 12 setting names must be checked against the current docs before implementing.

## Runtime and cost

- **Decided: single Worker.** Each base app and all its installed plugins bundle into **one Worker**. Plugins never run as separate Workers or behind service bindings.
- Workers cannot load code dynamically, so plugins are composed **at build time**. One request is one invocation, with no Worker-to-Worker calls. This is also the cheapest layout.
- Consequence: all plugins share the Worker's limits (bundle size, CPU time per request, subrequests) and its resources. The base app accounts for and limits each plugin's share.
- cf-infra provisions the Worker's resources and owns its configuration (bindings, routes, Access). Neither the app nor any plugin carries Cloudflare configuration.

## Build and deploy: Cloudflare API only

**Decided:** cf-infra builds and uploads the Worker using **only the Cloudflare API**. **No Wrangler** anywhere: not in cf-infra, the base app, apps or plugins.

- **Build:** a cf-infra workflow (Node 26) installs the app, runs `plugins:sync` and the contract checks, then turns the app's `.ts` files into JavaScript with Node's own `module.stripTypeScriptTypes()` (as in [Publishing](#language-and-runtime)). The installed base and plugin packages already ship `.js`.
- **Upload:** the workflow uploads the resulting ES modules to the Workers script upload endpoint as one multipart request, with metadata naming the main module and the bindings cf-infra provisioned. The Workers API accepts multiple modules, so no bundler is needed if every import resolves to an uploaded module.
- To verify when implementing: how the Workers runtime resolves bare package imports (`@scope/plugin-car/...`) between uploaded modules, and the upload size and module-count limits on the plan in use.

## Open questions

1. **Contract shape (to do):** the exact interfaces (neutral hooks, request chaining, the identity object, the capability catalogue, lifecycle).
2. **Registry (to do):** where `@scope` packages are published (npmjs, or a registry Worker on Cloudflare within the north star).
