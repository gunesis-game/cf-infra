# Delivery

Subject to the zero-cost north star in [AGENTS.md](../AGENTS.md).

## Who owns what

| | Owns |
| --- | --- |
| [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) | The contract: the interfaces, and the rules a package must follow. Published as `@gunesis-game/pnpm-plugin-cf-infra`. |
| cf-infra (here) | Every Cloudflare responsibility and decision: Workers, domains, Access, storage, logs, quotas and cost; the launcher that implements the interfaces, provisioning, checking and delivery |
| Apps | Their own code, against the interfaces only, including what each user may do in the app |

**Authentication is here, authorization is not.** cf-infra finds out who is signed in, and passes that on as the contract's `Identity`. Every app gets that identity and decides for itself what that person may do. The relay, the Workers and Access have no rules about that. The list of people who can sign in comes from the owner, and is the same for everything.

Nothing of the contract is repeated here, neither its interfaces nor its checks nor tests of its rules. The one exception is `.npmrc` and `pnpm-workspace.yaml`, which pnpm needs before it can install the contract package. Its version is pinned in `package.json`; a problem in the contract itself is reported as an issue on cf-infra-app, never worked around by redefining it here. Cloudflare decisions are never raised there: they are made and recorded here.

## Steps

1. **Scan** (`src/registry.ts`): list the npm packages of the organisation that owns this repository, and take the `latest` version of each. GitHub sometimes answers without `latest`, or with one that is no longer there: 6 of 450 answers on 2026-12-31, also for packages that were hours old. So a package is read up to five times, two seconds apart, before that counts as a failure.
2. **Skip what is unchanged** (`src/delivery.ts`): the Worker has a variable with a hash of every release and of this repository's sources, and with the version of each app on the page. If nothing changed, only Access and the addresses are verified.
3. **Install** (`src/app-installer.ts`): in a temporary folder, with the registry and supply-chain settings of the contract package, without package scripts and without the Cloudflare token.
4. **Check** (`src/contract-checker.ts`): run the contract package's own `check`, which reads the published package without changing or running it. A package without the `cfInfra` field in its `package.json` is not an app, and is ignored. `check` refuses apps made for a newer contract than the one pinned here, and for an older one that a later change broke. For an app that complies, its `wiring` then says which class to create, and what its constructor takes.
5. **Lock** (`src/project-builder.ts`): put the launcher, Node.js and all apps in one `package.json`, and let pnpm make the lockfile.
6. **Make the page** (`src/site-builder.ts`): the list of apps with that project, the [registry](#the-registry), the bootstrap scripts and the page itself.
7. **Publish** (`src/page-platform.ts`), only when started by hand: see [below](#publishing).

App code is never run in a workflow: it is only read, checked and uploaded.

Steps 1 and 3 to 6 run every day, with `deliver --dry-run` in a job without Cloudflare credentials. Without a Cloudflare account to compare with, step 2 is skipped and every package is checked each time.

Step 7 runs only with the input `publish` of the workflow. [Cost admission](cost-admission.md) still refuses every write to Cloudflare, except the few that the owner approved for the page and the relay: `scripts/cost-admission.ts` lists them, `src/cloudflare-api.ts` checks each one, and nothing can override it. Tests cover step 7 with an in-memory account.

## The registry

`https://apps.gunesis.net/npm/` is a registry for pnpm that is only static files (`src/package-registry.ts`). For each of our packages:

| File | What it is |
| --- | --- |
| `/npm/@gunesis-game/lobby` | The description that pnpm reads: the versions, their dependencies and the hash of each archive |
| `/npm/@gunesis-game/lobby/-/lobby-1.4.0.tgz` | The archive, exactly as the author published it |

- **Nobody can publish to it.** Authors publish to GitHub Packages, and this workflow copies from there what complies. Packages of others are not copied: pnpm gets those from npmjs.
- **There is no history.** It has exactly the versions in the lockfile: the apps, the packages of ours that they depend on, and the launcher, whose version comes from what is in it.
- **The lockfile has no addresses of ours**, because the archives are where pnpm expects them. So the workflow can make it with the same files on its own computer, and it works for the page.
- Cloudflare writes `@` as `%40` in addresses, and redirects pnpm to that. pnpm follows, with its token.
- The supply-chain settings of the contract apply on every computer too. Only the pinned Node.js may be newer than they allow, because a security release must not wait.

## When something is wrong

- **An update that fails or does not comply** does not take the app away. Users keep the version that is on the page now, which is taken from the registry again. The run ends as failed, and every later run tries again.
- **If that version cannot be had either**, nothing is published, and everyone keeps the page as it is.
- **An app disappears** from the page when its package is gone from the registry, or is no longer an app. The run says so. If the registry suddenly lists no packages at all, the run stops, because a wrong token is more likely.

## Publishing

There are two Workers. `cf-infra-relay` has the [relay](relay.md#how-it-works) and no address (`src/relay-platform.ts`). It is uploaded first, and only when its code or the secrets of [Google Drive](drive.md#google-drive) changed, because that ends every connection. Those secrets are bindings of the type `secret_text`, which Cloudflare never shows again; the Worker only keeps a hash of everything that was uploaded. `cf-infra` has static files and one address, `apps.gunesis.net`. The files are uploaded through the Cloudflare API, which only asks for those that it does not have yet.

1. **Check Access.** Both applications and the policy must be exactly as the **Setup Cloudflare** workflow (`scripts/setup-cloudflare.ts`) makes them. Delivery never creates or changes anything of Access. An application covers a host name, not a Worker, because Access on a Worker refuses WebSockets.
2. **Check the addresses.** Access covers only `apps.gunesis.net`, so the Worker may have no other. The run stops if it has one, or if that address belongs to another Worker.
3. **Create the Worker** if it is missing, without files, because Cloudflare can give a new one a `workers.dev` address. That and its previews are turned off before any file is uploaded, and checked in every run.
4. **Upload** the files, and then the Worker with them.
5. **Connect the address**, if it is not connected.

It never deletes anything, and never takes over a Worker or an address that it did not make.

### The Worker

Cloudflare serves the static files itself and starts the Worker (`src/worker/`) only for other paths. It answers `/identity`: who is signed in, as `{ user, email }`. It also connects launchers to the relay, at `/relay`, and passes on what programs [send to a channel over HTTP](relay.md#sending-over-http), at `/channels/<name>`.

- It checks the token that Access adds to each request: its signature, the organisation, the application that the path belongs to, and the time. Cloudflare gives a Worker with static files no `ctx.access`, so it has to do this itself.
- `user` is the Access user ID. A service token has no user and email, so it gets `401`.
- It reads the keys of Access at most once an hour, and at most once a minute for a key that it does not know. If they cannot be read, it answers `503` and lets nobody in.

## What an app gets

The launcher implements the interfaces on the computer of the user, see [Running an app](launcher.md#running-an-app).

| Contract | Implementation |
| --- | --- |
| `Bootstrap`, `GroupChannel`, `HubChannel` | Created on the first request or message, in a process of its own. Its constructor gets what it takes: `Mount`, and the objects below for its own interfaces. An app on a [channel](relay.md#messages-and-channels) also gets the messages there, from when [a user opened it](relay.md#when-an-app-is-subscribed). |
| `StateProducer` | Sends what the app gives it to its channel, through the [relay](relay.md#how-it-works), and returns the answer |
| `StateConsumer` | Returns what was sent with a message, as text or bytes |
| `Folder` | The path of a [folder](launcher.md#the-folders-of-an-app) on the user's computer that only this app can use |
| `UserFiles`, `SharedUserFiles` | Keeps the [files](drive.md) of a user, and those that belong to everyone on a channel, and brings them to every launcher that may have them |
| `ChildProcesses` | The permission to start the [programs that the author named](launcher.md#the-programs-of-an-app), which the launcher watches. Only on Windows |
| `Mount` | `http://<app>.localhost:4100` followed by the declared path exactly as it is. The host that the author wrote is never used. Locked: every attempt to change it throws an error. |
| `Context` | `request`, `identity`, `senderApp` and `logger`, made for each request and message. `senderApp` is also undefined for a message that came over HTTP |
| `Identity` | What the Worker says about the user who signed in to the launcher, or for a message, about the one where it was sent, or who signed in to the program that sent it |
| `Logger` | A log file on the user's computer; at most 50 messages of 2,000 characters per level and request, after which `enqueue` returns `false` |

Requests outside the path get `404` before the app runs. If the app throws, the browser gets a generic `500` and the error is logged. For a message, the sender is told that there is no answer.

## Cost

Limits read from the Cloudflare docs on 2026-12-13. Nothing here needs a paid feature, except that the CPU limit setting is only accepted on the paid plan (see below).

| Resource | Free plan | Here |
| --- | --- | --- |
| Requests for static files | free, unlimited | the page, and every download of pnpm |
| Worker requests | 100,000 per day | about 4 an hour for each launcher in use, so about 1,000 a day for 25 people who use it for 10 hours |
| CPU per request | 10 ms | 10 ms, enforced with `limits.cpu_ms`; one signature is checked |
| Static files | 20,000 per version, 25 MiB each | 8 with the launcher, and two more per package of ours, at most 12.5 MiB each |
| Workers, Access applications | 100, 50 | 2, 2 |
| Variables | 5 KB each | at most 2,500 bytes, enough to remember about 100 apps |
| Logs | 0.5 GB per day | only when the keys of Access cannot be read |

- The [relay](relay.md#cost-and-quotas) has its own limits and estimate.
- The estimate is not a limit: someone who is signed in could ask `/identity` without end. The owner accepted that for this page only.
- If the account returns to the free plan, remove `limits` from the upload metadata.
- The daily runs make no Cloudflare calls at all. Publishing an unchanged page makes only read calls.

## Is the contract enough?

Assessed for version 0.14.1.

**For an HTTP app with sign-in and logs: yes.** The launcher implements every interface that it uses.

**For unattended CI/CD: yes.** A published app names its contract version, the contract package checks it, and the way the root creates and uses an app is specified. The contract checks nothing in an app's dependencies, so an app can comply and still not run.

**For apps that exchange messages, or keep something: yes.** [Files](drive.md) of any size can follow the user or be shared. Messages go over [channels](relay.md#messages-and-channels), and an app that asks for a folder gets one. What is sent and kept, and keeping that consistent, is up to the authors.

[Running an app subscribes it](relay.md#when-an-app-is-subscribed), and delivery publishes all of them alike. The contract leaves to cf-infra when that is.

**For apps that need more: no.** There is nothing for scheduled work, work after the response, service callers, or configuration and secrets ([cf-infra-app#7](https://github.com/gunesis-game/cf-infra-app/issues/7)). Each needs an interface in cf-infra-app first, then an implementation in the launcher here.

What this repository has to decide when such an interface exists:

- **Work after the response:** the launcher may stop the process of an app, so it has to know what is still running.
- **Service callers:** whether Access accepts service tokens. Today the Worker answers them with `401`.
- **Scheduled work, configuration and secrets:** where they run or are kept, within the limits of [AGENTS.md](../AGENTS.md).
