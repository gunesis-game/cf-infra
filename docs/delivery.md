# Delivery

Subject to the zero-cost north star in [AGENTS.md](../AGENTS.md).

## Who owns what

| | Owns |
| --- | --- |
| [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) | The contract: the interfaces, and the rules a package must follow. Published as `@gunesis-game/pnpm-plugin-cf-infra`. |
| cf-infra (here) | Every Cloudflare responsibility and decision: Workers, domains, Access, storage, logs, quotas and cost; the host that implements the interfaces, provisioning, checking and delivery |
| Apps | Their own code, against the interfaces only, including what each user may do in the app |
| The state store, one author's package | Keeping the data of all apps: its files, checks and backups, and who may read or change which item |

**Authentication is here, authorization is not.** cf-infra finds out who is signed in, and passes that on as the contract's `Identity`. What that person may do is decided by the app or the store that receives it. The relay, the Workers and Access have no rules about that. The list of people who can sign in comes from the owner, and is the same for everything.

Nothing of the contract is repeated here, neither its interfaces nor its checks nor tests of its rules. The one exception is `.npmrc` and `pnpm-workspace.yaml`, which pnpm needs before it can install the contract package. Its version is pinned in `package.json`; a problem in the contract itself is reported as an issue on cf-infra-app, never worked around by redefining it here. Cloudflare decisions are never raised there: they are made and recorded here.

## Steps

1. **Scan** (`src/registry.ts`): list the npm packages of the organisation that owns this repository, and take the `latest` version of each.
2. **Skip what is unchanged** (`src/delivery.ts`): a Worker carries a tag with the hash of the package's integrity, this repository's sources, its lockfile and the Worker's address. If it matches, only the Access application and the URL are verified.
3. **Install** (`src/app-installer.ts`): in a temporary folder, with the registry and supply-chain settings of the contract package, without package scripts and without the Cloudflare token.
4. **Check** (`src/contract-checker.ts`): run the contract package's own `check`, which reads the published package without changing or running it. A package without the `cfInfra` field in its `package.json` is not an app, and is ignored. `check` refuses apps made for a newer contract than the one pinned here, and for an older one that a later change broke. For an app that complies, its `wiring` then says which class to create and what its constructor takes, and whether the package is the state store. There can be only one: if two packages implement `StateStore`, the run fails and names both.
5. **Build** (`src/worker-builder.ts`): strip types with Node, let V8 find the imports, and collect each file as a Worker module. There is no bundler. Which module formats are accepted is decided here, for an app and its dependencies alike: only ES modules with static imports. This step refuses CommonJS files, import attributes (such as JSON modules) and every dynamic `import()`. It also refuses `cloudflare:` imports in dependencies, which the contract only checks in an app's own code. An app that needs data kept, described by interfaces that extend `Stateful`, is refused here too (see [Mount](#mount)).
6. **Deliver** (`src/worker-platform.ts`), **blocked by [cost admission](cost-admission.md)**: upload, Access application, and only then the URL.

App code is never run in a workflow: it is only read, parsed and uploaded.

Steps 1 and 3 to 5 run today, with `deliver --dry-run` in a job without Cloudflare credentials. Without a Cloudflare account to compare with, step 2 is skipped and every package is checked each time.

Step 6 is refused in three places: the workflow job is disabled, `deliver.ts` stops before it reads any credentials, and `src/cloudflare-api.ts` refuses every write. All use `scripts/cost-admission.ts`, which has no override. Tests cover step 6 with an in-memory account.

## Access

The **Setup Cloudflare** workflow (`scripts/setup-cloudflare.ts`) prepares the domain, the policy and the Access application of `apps.gunesis.net`, and is the only place that changes them. The owner supplies the email addresses as a repository secret. An application covers a host name, not a Worker, because Access on a Worker refuses WebSockets.

Delivery uses only the existing Google provider and the reusable policy `cf-infra-apps`. It never creates or changes either. An existing Access application that differs from what delivery would create stops the delivery of that app.

## The host

`src/host/` runs in front of the app in the same Worker, one Worker per app.

| Contract | Implementation |
| --- | --- |
| `Bootstrap` | Created on the first request, one instance per isolate, so any number at once. Its constructor gets `Mount` if it takes that. |
| `Stateful` | Not supported yet, see [Mount](#mount) |
| `Mount` | Built into the Worker at delivery, and locked: every attempt to change it throws an error. |
| `Context` | `request`, `identity` and `logger`, made for each request |
| `Identity` | `user` is the Access user ID, `email` the verified address. A request without both is not signed in, and gets `401` before the app runs, including requests with a service token. |
| `Logger` | Workers Logs; at most 50 messages of 2,000 characters per level and request, after which `enqueue` returns `false` |

The app never sees the Access token: its header and cookies are removed. If the app throws, the client gets a generic `500` and the error is logged.

### Mount

An app declares a path, and describes the data it needs kept in interfaces that extend `Stateful`. What happens with that is decided here:

- **Domain:** the owner decided on 2026-12-13 that everything lives under `gunesis.net`. The code described here still builds `workers.dev` addresses. It cannot upload anything, and the [approved design](data-relay.md) replaces it, so it is not changed first.
- **Address:** each app has a Worker and a host of its own, `https://cf-infra-<app>.<subdomain>.workers.dev`, followed by the declared path exactly as it is. The host that the author wrote is never used. Because no two apps share a host, their paths cannot conflict. If apps are ever put on one host, delivery must refuse a path that overlaps with another app's.
- **Requests outside the path** get `404` before the app runs, including the path without its final `/`. Access still comes first, so someone who is not signed in gets `401` whatever the path.
- **A new address**, for example after the account's `workers.dev` subdomain changes, makes the next delivery build the Worker again.
- **Apps that keep data are refused.** The contract makes the root implement `Stateful` and let every instance of an app reach the same data, and this host has nowhere to keep it yet. A design that runs apps on users' computers is [approved](data-relay.md), but not built yet. In it the data is kept by the package of an author, not by cf-infra. The scan already recognises that package, but nothing runs its `StateStore` class yet.

## Cost

Limits read from the Cloudflare docs on 2026-12-12. Nothing here needs a paid feature, except that the CPU limit setting is only accepted on the paid plan (see below).

| Resource | Free plan | Here |
| --- | --- | --- |
| Workers | 100 | at most 25, enforced |
| Custom Access applications | 50 | at most 25, one per Worker |
| CPU per request | 10 ms | 10 ms, enforced with `limits.cpu_ms` |
| Requests | 100,000 per day | only signed-in users reach a Worker |
| Logs | 0.5 GB per day | limited per request by the logger |

- Apps get no storage, so requests, CPU time and logs are all that they can use.
- If the account returns to the free plan, remove `limits` from the upload metadata.
- Today's runs make no Cloudflare calls at all. Once live, a daily run of an unchanged registry makes only read calls.
- Before cost admission is opened, logging needs a bound too, not only requests and CPU time.

## Is the contract enough?

Assessed for version 0.6.1.

**For an HTTP app with sign-in and logs: yes.** Every interface it uses maps onto a free Cloudflare product.

**For unattended CI/CD: yes.** A published app names its contract version, the contract package checks it, and the way the root creates and uses an app is specified. The contract does not check module formats, or anything in an app's dependencies, so an app can comply and still be refused by the build here. Its author then only learns that after publishing.

**For apps that keep data: yes in the contract, not yet here.** One package keeps the data of all apps, as `StateStore`, and the contract leaves it to this repository where that runs. See [Mount](#mount).

**For apps that need more: no.** There is nothing for scheduled work, work after the response, service callers, configuration and secrets, or files too large to keep in memory ([cf-infra-app#7](https://github.com/gunesis-game/cf-infra-app/issues/7)). Each needs an interface in cf-infra-app first, then an implementation in the host here.

What this repository has to decide when such an interface exists:

- **Work after the response:** Workers may cancel a promise that is not awaited once the response is sent, so the host must register it with the request's context.
- **Service callers:** whether Access accepts service tokens for an app. Today the host answers them with `401`.
- **Scheduled work, configuration and secrets, large files:** which Cloudflare product provides them, within the limits of [AGENTS.md](../AGENTS.md).
