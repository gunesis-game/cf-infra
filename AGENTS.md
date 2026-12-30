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

1. **The page, approved by the owner on 2026-12-13.** The Worker `cf-infra`, with the static files of the page, may be uploaded and connected to `apps.gunesis.net`, to test the real sign-in. It may stay online afterwards.
   - Expected cost: $0. Expected usage for the test: under 100 Worker requests, against our ceiling of 50,000 a day. Static files are free.
   - Accepted risk: the plan has no hard stop, so this is an estimate, not a limit. Only people on the sign-in list can reach the page.
   - The upload is started by hand, with the **Deliver** workflow. Uploading automatically needs a new approval.
2. **The relay, approved by the owner on 2026-12-13.** The Worker `cf-infra-relay`, with one Durable Object and no address, may be uploaded and bound to the Worker `cf-infra`, to test it with the real Cloudflare.
   - Expected cost: $0. Expected usage for the test: under 200 Durable Object requests a day, against our ceiling of 16,100. The relay itself stops at 90% of that (`src/relay/daily-count.ts`).
   - Accepted risk: that limit was only tested with Cloudflare imitated, so the real numbers have to be looked at in the first days.
   - Free alternative: requests without open connections, which would use about eight times as much.
   - Its storage may have the count of the day and, approved on 2026-12-30, the manifest of [Drive](docs/drive.md), and nothing else. The manifest has the names, sizes, times and addresses of the files of all users, and the email address of who saved a shared one. Expected cost: $0. Expected use: under 10 rows written for each saved file, and about 30 MB for 100,000 files. The relay itself refuses more than 5,000 changes a day, which is 50,000 rows, and more than 2.5 GB. It never has the contents of files. Apps that use the relay may be delivered: the owner approved that the same day, after the connection was tested.

3. **Sending to a channel over HTTP, approved by the owner on 2026-12-14.** Programs may send to `https://apps.gunesis.net/channels/<name>`, in the same two Workers, behind an Access application of its own. The design is [docs/relay.md](docs/relay.md#sending-over-http).
   - Expected cost: $0. Expected usage for the test: up to 100 HTTP requests a day, which is 100 Worker requests and about 110 Durable Object requests. More regular use needs a new look at the real numbers.
   - A program acts as the user who signed in to it, and can send to every channel as that user.
   - This closes once half of the relay's limit of the day is used, so that apps can go on.
   - Accepted risk: Worker requests have no strict limit, as for the page.
   - Uploading it, and running **Setup Cloudflare** for the second application, need the owner's approval each time.

4. **The channel `drive`, approved by the owner on 2026-12-17.** The relay `cf-infra-relay` answers the channel `drive` itself and calls Google Drive as the user of the connection. The design is [docs/drive.md](docs/drive.md).
   - Expected cost: $0. Expected usage for the test: under 300 messages a day, against the relay's limit of about 290,000. More regular use needs a new look at the real numbers.
   - It changes exception 2: the relay gets the secrets `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET` and `DRIVE_SEAL_KEY`, and `cf-infra` passes it one more header. The relay still has no address, and its storage never has a token or contents.
   - Accepted risk: a part of a file keeps the single Durable Object waiting for Google, which is billed as duration. That is why a part is at most 4 MiB.
   - It needs no new call: the secrets go up with the upload of the relay that is already allowed. Uploading it needs the owner's approval each time, as for exception 1.

They cover nothing else: no other Worker, address, Durable Object, storage or schedule. `scripts/cost-admission.ts` allows exactly these calls. R2 is part of the design of Drive, and is **not** approved.

## In development, not in production

Both the code and the infrastructure as code are still very much in development. There are no users or data to protect yet.

- **Replace, do not migrate.** When something gets a new design, remove the old one in the same change. Write no migration steps, compatibility code, fallbacks to the old way, feature switches or guards for the move. Installing again is fine.
- **Keep it small.** Use what pnpm, Node.js and Cloudflare already do, instead of writing it again or checking it again after them.
- This does not relax the rules about cost, Access, secrets and untrusted apps.

## Language and runtime (strict)

- **pnpm 12 only, without exception.** Use pnpm and its own toolchain for all package-management operations, locally, in CI, scripts, workflows, releases, and deployment: installation, dependency management, execution, auditing, packing and publishing.
- **Never use npm or its associated tooling**, including `npm`, `npx`, `npm exec`, `npm ci`, `npm install`, `npm run`, or `npm publish`, even for bootstrapping pnpm or as a temporary fallback. Do not use alternative package managers either. Bootstrap pnpm using a pnpm-native standalone distribution or the official pnpm setup action, without invoking npm. Use `pnpm exec`, `pnpm dlx` (subject to dependency security rules), `pnpm run`, `pnpm audit`, `pnpm pack` and `pnpm publish` as appropriate.
- Commit only pnpm lockfiles; reject npm lockfiles and npm/npx command usage in project scripts and workflows. Pin the pnpm version and enforce this rule in CI and the workspace rules.
- The npm-compatible package format, registry protocol, `.npmrc` configuration and external packages hosted on npmjs are not npm tooling and remain permitted. Native Node.js execution and built-in APIs remain permitted under the runtime rules.

- **Node.js 26 only**, everywhere: packages, scripts and every GitHub Actions job (`node-version: 26`). No other Node version.
- **Native TypeScript only:** code runs through Node 26's built-in type stripping. **Never add `typescript`** or any other compiler/transpiler (`tsc`, `tsx`, `ts-node`, Babel, etc.) as a dependency.
- Erasable syntax only: no `enum`, runtime `namespace`, parameter properties, `import =` aliases, decorators or `.tsx`. Use `import type` for types and `.ts` extensions in relative imports. ESM (`"type": "module"`).
- Node does no type checking, so behaviour is covered by tests (`node:test`).
- Code in `src/` follows cf-infra-app's style: one class or interface per file, no free functions, no `static`, `#private` fields, collaborators passed to the constructor. `deliver.ts` only connects the classes.

## Project overview

`cf-infra` is the **provisioning and CI/CD project for Cloudflare**. It scans GitHub Packages for the npm packages of the organisation that owns this repository, checks each one against the contract, and publishes the compliant ones as a static pnpm registry on Cloudflare, from which pnpm installs them on users' computers. Read [docs/delivery.md](docs/delivery.md) before changing any of it.

- **The contract lives in [cf-infra-app](https://github.com/gunesis-game/cf-infra-app)**, published as `@gunesis-game/pnpm-plugin-cf-infra`. Never define, copy or extend its interfaces or rules here: use the published package.
- **The contract is the only thing that apps and cf-infra share.** Both sides comply with it, and neither depends on anything else of the other. If cf-infra moves to other infrastructure (another provider, another product, a rewrite), every app that complies keeps working without a change. So never give an app anything that ties it to how cf-infra works: no API, request format, address, identifier, limit or error of a provider such as Cloudflare or Google, and no format of the state that only cf-infra defines. If an app needs something the contract does not offer, raise it on cf-infra-app in terms that any infrastructure could meet, and do not offer a way around it here meanwhile. The owner decided this on 2026-12-17, after the `drive` channel had been given a state in the form of Google Drive requests ([cf-infra-app#25](https://github.com/gunesis-game/cf-infra-app/issues/25)).
- **Never change cf-infra-app from work on this repository.** If something in it blocks this project, create an issue there, within the limits below.
- **Every Cloudflare responsibility and decision belongs to this repository:** Workers and how they are built, domains and URLs, Access, storage products, logs, quotas, cost and deployment. cf-infra-app never decides or overrides one. If it states or enforces something about Cloudflare, that does not bind this repository: decide here, and record the decision in `docs/delivery.md`.
- **Only raise an issue on cf-infra-app about the contract itself:** its interfaces, its rules for packages, its `check`, or its own package. Describe what an app or the root needs without Cloudflare products, limits or behaviour, and never ask it to make, document or enforce a Cloudflare decision. If the problem can be solved here without redefining the contract, solve it here and raise no issue.
- **Where the code is:** `src/launcher/` runs apps on users' computers and implements the contract's interfaces there (see [docs/launcher.md](docs/launcher.md)), `src/page/` and `src/bootstrap/` are what users see and download, `src/worker/` is the Worker behind the page and the [addresses of the channels](docs/relay.md#sending-over-http), `src/relay/` is the Durable Object that connects computers ([docs/relay.md](docs/relay.md)) and keeps the manifest of Drive ([docs/drive.md](docs/drive.md)), the rest of `src/` checks and delivers, and `scripts/` holds cost evidence, cost admission and Access setup.
- **Never document or track the apps of authors here**, decided by the owner on 2026-12-29. No name, version, status or purpose of an app that implements the contract belongs in the code, docs, tests or issues of this repository. Which apps there are is only in the package registry, and delivery finds them there. Say "an app" when a result needs one.
- **Authentication is here, authorization is not.** cf-infra establishes who is signed in and passes that on as the contract's `Identity`. Every app gets the identity and decides for itself what that user may do, in its author's code. Never put such a rule in the launcher, the relay, a Worker, Access, a workflow or a secret. The responsibilities are listed in `docs/delivery.md`.
- **Apps only exchange messages.** There is no such thing as a question or a request for data: an app sends a message to a channel, whoever is subscribed gets it, and what it carries can be anything. The contract calls that the state. Never look at, describe or check it here. What an app keeps in its folders, and how, is up to its author too.
- **All computers are alike, and so are their connections.** Each has one WebSocket to the relay, in one class (`src/launcher/relay-connection.ts`), over which messages and answers go in both directions. Nothing is a "host" or a "client": no role, name, message, class or branch for one. Which apps are subscribed only decides where the relay sends messages.
- **A channel has rules for delivery, and nothing else.** A **Hub channel** has one subscriber at a time, the **hub**. A **Group channel** has any number, each gets every message, and the first answer wins. The author chooses the name, and the same name is the same channel for every app. It is not tied to computers or users: the verified identity only goes along, and cf-infra never filters. The relay is not the hub. Never define, name or explain a channel by what an app does with it, such as saving data.
- **The channel `drive` is the first exception, decided by the owner on 2026-12-17.** The relay answers it itself: it reads the state, calls Google Drive as the user of the connection, and nobody else can subscribe to it. Google's token never leaves Cloudflare. The design is [docs/drive.md](docs/drive.md), and its cost is approved exception 4. Only the launcher sends to it, to connect Drive and for the contract's `UserFiles` and `SharedUserFiles`, and it refuses that an app sends to it. An app only gets those, and never learns of Google.
- **Drive is one thing, decided by the owner on 2026-12-30.** Every file comes over WebRTC first, straight from another launcher that has it, and from Google Drive if that does not work. R2 may come later, as a copy for a while. The relay has the one manifest that counts, and every launcher has a copy of all of it. Contents are kept under their SHA-256, also in Google Drive, where no name says what a file is. Drive knows users and no computers. A shared file belongs to nobody, and only the channel and the name of the interface say which one it is, never the app. The launchers have no channels of their own, and there is no TURN server, because that could become a cost. The design is [docs/drive.md](docs/drive.md).
- **HTTP gets no second way into the relay.** A request to the address of a channel becomes a message like any other, over a connection like any other. It is for every program and protocol: never look at the body, and write nothing for a certain one.
- **The channel of an app is the one thing that may be known before it runs**, decided by the owner on 2026-12-14. The author declares it in the contract, and delivery, the list and the installation may use it, because it says how messages are delivered and not what the app does. Never decide, check or expect anything else about an app earlier: no setting, key, filter, count or rule for it, and no address, policy or secret of its own.
- **A message is sent as the user who is signed in where the sending app runs**, or who signed in to the program that sent it. The relay takes that from the connection, never from the message, also if the app sends it because of a message from someone else. The name of the sending app is information, and not proof.
- **An app is subscribed from when a user opens it, nobody takes a channel from it, and nobody takes over by itself when it stops.** The relay refuses a second hub and another kind for the same name, also on the same computer, because everyone can open every app. A refused app tries again only when its process starts again. The contract leaves this to cf-infra.
- **The interface of an app is the permission for its folders.** The launcher gives the app a path for each name that the author declared, as the contract asks, and adds no rules, options or checks of its own. Everything of the launcher is in one folder, `cf-infra`. There is no separate one for data. Private and shared files (`UserFiles`, `SharedUserFiles`) follow the contract's rules in the same way, and the launcher keeps them through the channel `drive`.
- **An app may start only the programs that its author named in the contract**, decided by the owner on 2026-12-29. The launcher watches everything that starts, ends anything else, and never ends an app for an update while its programs work. The declaration is enough: ask the user about a stop, and not about the list. The design is in [docs/launcher.md](docs/launcher.md#the-programs-of-an-app).
- **There is no "store" here.** Never use that word in code, docs or messages.
- **Apps are untrusted input.** Never run their code or package scripts in a workflow, and never give their installation the Cloudflare token.
- **Everything lives under the domain `gunesis.net`.** Every public address is a subdomain of it, one level deep so that the free certificate covers it. Never publish on `workers.dev` or another domain. The address is in `README.md`.
- **Access comes first.** A Worker gets a URL only after Cloudflare Access protects it, and the Worker refuses requests that Access did not authenticate.

## Package registry

Read packages from the organisation-specific endpoint `https://npm.pkg.github.com/gunesis-game/`: external package metadata is proxied by GitHub, while external tarball URLs point directly to npmjs. GitHub Packages needs authentication even for public packages: a token with `read:packages`, kept out of committed configuration. This repository publishes no packages there. Do not introduce a new organisation.

**Users get packages from our own registry, approved by the owner on 2026-12-14.** It is static files at `https://apps.gunesis.net/npm/`, in the Worker `cf-infra`, behind the same sign-in and covered by the first approved exception.

- It serves pnpm, but nobody can publish to it. Only the **Deliver** workflow writes it, through the Cloudflare API.
- It has only the versions that are in use now, and no history. GitHub Packages keeps that.
- It costs nothing: requests for static files are free, and no Worker, storage or other product is added for it.
- pnpm does the installing: choosing versions, the lockfile, checking downloads, Node.js and the launcher itself. Never write code for any of that.

## Zero Trust (mandatory)

- Preserve the existing Google identity provider (type `google`). Discover it by name and type using the Access API; fail if missing or ambiguous. Never create, replace, disable, or modify it.
- Human Access applications must allow only this provider. Reusable Allow policies must require its login method and explicitly include the email addresses that can sign in. They say nothing about what someone may do. Never use Everyone or bypass policies.
- This repository and its workflow logs are public. Email addresses are supplied only as the repository secret `ACCESS_USER_EMAILS`, never as workflow inputs, and are never printed.
- Where programs on the internet may send users back to after the sign-in is the repository secret `ACCESS_RETURN_ADDRESSES`, in the same way. Never name such a program or its address in code.
- Do not infer email addresses from repository ownership or account metadata. Require explicit membership supplied by the owner. Machine access requires a separately approved service-token policy.
- Access policy and application setup must be idempotent, default-deny, and use only reusable policy references. Do not overwrite unmanaged existing policies or applications.

## Authentication and secrets

- The Cloudflare API token is saved as the GitHub Actions secret **`CF_INFRA_TOKEN`**.
- In the Cloudflare dashboard this token is named **`cf-infra`** (an account API token, under Manage Account → Account API Tokens).
- Use it in workflows as `${{ secrets.CF_INFRA_TOKEN }}`, sent as `Authorization: Bearer <token>` to `https://api.cloudflare.com/client/v4/`.
- If a workflow needs a permission the token does not have, say which permission is missing; changing the token's scopes is done by a human in the Cloudflare dashboard.

### Secret-handling rules

- Never hard-code the token or any other credential in workflows, scripts, docs or commit messages.
- Never `echo`/print the token or full API responses that might contain secrets; mask any derived sensitive values with `::add-mask::`.
- Never commit `.env` files or other local credential files.

## Workflow conventions

- Workflows live in `.github/workflows/*.yml`, one concern per workflow.
- Prefer `workflow_dispatch` (with typed `inputs`) for provisioning and setup; delivery also runs on `push` to `main` and once a day.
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
- Run `pnpm test`.
- Keep `README.md` up to date with the list of workflows, their inputs and what they create.
- `docs/` has one document for each responsibility: `delivery.md` (checking and publishing), `launcher.md` (installing, signing in and running apps), `relay.md` (channels and messages, also over HTTP), `drive.md` (files) and `cost-admission.md` (the evidence on costs). Put something new into the one that it belongs to, instead of a new document.
