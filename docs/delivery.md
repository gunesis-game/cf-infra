# Delivery

Subject to the zero-cost north star in [AGENTS.md](../AGENTS.md).

## Who owns what

| | Owns |
| --- | --- |
| [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) | The contract: the interfaces, and the rules a package must follow. Published as `@gunesis-game/pnpm-plugin-cf-infra`. |
| cf-infra (here) | Cloudflare: the host that implements the interfaces on Workers, provisioning, checking and delivery |
| Apps | Their own code, against the interfaces only |

Nothing of the contract is copied here. Its version is pinned in `package.json`; a problem in it is reported as an issue on cf-infra-app, never worked around by redefining it here.

## Steps

1. **Scan** (`src/registry.ts`): list the npm packages of the organisation that owns this repository, and take the `latest` version of each.
2. **Skip what is unchanged** (`src/delivery.ts`): a Worker carries a tag with the hash of the package's integrity, this repository's sources and its lockfile. If it matches, only the Access application and the URL are verified.
3. **Install** (`src/app-installer.ts`): in a temporary folder, under this repository's supply-chain rules, without package scripts and without the Cloudflare token.
4. **Check** (`src/contract-checker.ts`): run the contract package's own pnpm hook on a copy of the published package. A package with neither a `./bootstrap` export nor `config/cf-infra.json` is not an app, and is ignored. The hook repairs what it can, so an `exports` field that it would change is also a failure.
5. **Build** (`src/worker-builder.ts`): strip types with Node, let V8 find the imports, and collect each file as a Worker module. There is no bundler, so the app and its dependencies must be ES modules, without `cloudflare:` imports, import attributes or computed dynamic imports.
6. **Deliver** (`src/worker-platform.ts`), **blocked by [cost admission](cost-admission.md)**: KV namespace, upload, Access application, and only then the URL.

App code is never run in a workflow: it is only read, parsed and uploaded.

Steps 1 and 3 to 5 run today, with `deliver --dry-run` in a job without Cloudflare credentials. Without a Cloudflare account to compare with, step 2 is skipped and every package is checked each time.

Step 6 is refused in three places: the workflow job is disabled, `deliver.ts` stops before it reads any credentials, and `src/cloudflare-api.ts` refuses every write. All use `scripts/cost-admission.ts`, which has no override. Tests cover step 6 with an in-memory account.

## Access

Delivery uses only the existing Google provider and the reusable policy `cf-infra-apps`, which the owner creates with the **Setup Access policy** workflow. It never creates or changes either. An existing Access application that differs from what delivery would create stops the delivery of that app.

## Custom domains

`scripts/attach-worker-domain.ts` and `scripts/deploy-worker.ts`, whose API client it shares, predate this design. They expect a Worker that verifies the Access token itself, with `ACCESS_ISSUER` and `ACCESS_AUDIENCE` bindings and no workers.dev URL. They refuse the Workers built here, which rely on the identity that Access gives the Worker. Both stay blocked by cost admission; adapt or remove them when custom domains are needed.

## The host

`src/host/` runs in front of the app in the same Worker, one Worker per app.

| Contract | Implementation |
| --- | --- |
| `Bootstrap` | Created without arguments on the first request, one instance per isolate |
| `Identity` | `user` is the Access user ID, `email` the verified address. A request without both gets `403` before the app runs, including requests with a service token. |
| `KeyValueStore` | The app's own KV namespace |
| `Logger` | Workers Logs; at most 50 messages of 2,000 characters per level and request, after which `enqueue` returns `false` |

The app never sees the Access token: its header and cookies are removed. If the app throws, the client gets a generic `500` and the error is logged.

## Cost

Limits read from the Cloudflare docs on 2026-12-12. Nothing here needs a paid feature, except that the CPU limit setting is only accepted on the paid plan (see below).

| Resource | Free plan | Here |
| --- | --- | --- |
| Workers | 100 | at most 25, enforced |
| Custom Access applications | 50 | at most 25, one per Worker |
| KV namespaces | 1,000 | one per app |
| CPU per request | 10 ms | 10 ms, enforced with `limits.cpu_ms` |
| Requests | 100,000 per day | only signed-in users reach a Worker |
| KV reads / writes | 100,000 / 1,000 per day | **not enforced**, depends on the apps |
| Logs | 0.5 GB per day | limited per request by the logger |

- KV usage is the one limit that an app can exceed. On the paid plan there is no hard stop, and counting it would itself cost KV writes, so check an app's writes before publishing it.
- If the account returns to the free plan, remove `limits` from the upload metadata.
- Today's runs make no Cloudflare calls at all. Once live, a daily run of an unchanged registry makes only read calls.
- Before cost admission is opened, per-app KV usage and logging need a bound too, not only requests and CPU time.

## Is the contract enough?

Assessed for version 0.1.0.

**For an HTTP app with sign-in, key-value storage and logs: yes.** Every interface maps onto a free Cloudflare product, and the published package is enough to check and build from.

**For unattended CI/CD: workable, with gaps.** This repository handles them strictly, so the result is a refused delivery and not a broken Worker:

| Gap in the contract | Effect here |
| --- | --- |
| It requires a pnpm version that its own minimum release age still blocks | Developers cannot work on a configured app until that pnpm version is old enough |
| It does not make sure that `src/` and `config/` are published | The app passes locally, and is refused here |
| No version or marker in the published manifest | Apps are recognised by their `./bootstrap` export, and cannot be matched to a contract version |
| No read-only check for a published package | The pnpm hook is run on a copy |
| Constructor, lifetime, and who implements `Identity`, `KeyValueStore` and `Logger` are unspecified | The host calls `new App()` and ignores every export but `./bootstrap` |
| Cloudflare imports, non-erasable TypeScript and CommonJS are not rejected | Refused when building |

**For apps that need more: no.** There is nothing for scheduled work, work after the response, service callers, configuration and secrets, listing or expiring keys, or databases and files. Each needs an interface in cf-infra-app first, then an implementation in the host here.
