# cf-infra

Provisioning, continuous integration and delivery to Cloudflare for the organisation's applications.

Applications are npm packages that follow the contract of [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) and contain no Cloudflare code. This repository finds them in GitHub Packages, checks them against that contract and builds each one as its own Worker. How it works, and what the contract does not cover yet: [docs/delivery.md](docs/delivery.md). cf-infra only finds out who is signed in. What a user may do, and how data is kept, is decided in the packages of authors: [who owns what](docs/delivery.md#who-owns-what).

> **Nothing is uploaded to Cloudflare yet.** Every live write of a Worker is refused until account-wide usage ceilings can be enforced. There is no flag to override this. See [docs/cost-admission.md](docs/cost-admission.md).

## Workflows

| Workflow | Runs | What it does |
| --- | --- | --- |
| **CI** (`ci.yml`) | pull requests, pushes to `main`, weekly | Checks the toolchain, runs the tests and audits dependencies. Runs the bootstrap scripts on Windows and Linux, with the real download of Node.js. Has no Cloudflare credentials. |
| **Deliver** (`deliver.yml`) | daily, on pushes to `main` that change the delivery code, and by hand | Scans the registry, and checks and builds every app. The job that uploads is disabled by cost admission. |
| **Cloudflare cost preflight** (`cost-preflight.yml`) | by hand | Read-only report of resources, usage and billing. Never changes anything, and never opens cost admission. |
| **Setup Cloudflare** (`setup-cloudflare.yml`) | by hand | Prepares the domain, who may sign in, and Cloudflare Access in front of the address. Has no inputs, see [Setup](#setup). Uploads no Worker, and only changes what differs. |

Everything is, or will be, under the domain `gunesis.net`. There is one address, `apps.gunesis.net`, for the page, the apps and the relay. Everyone in `ACCESS_USER_EMAILS` may sign in.

Nothing answers there yet. The launcher, which will run the apps on users' computers, is [built and tested](docs/data-relay.md#order-of-work), but not published. The delivery code still follows an older design, which the [approved one](docs/data-relay.md) replaces. Once cost admission exists, that older **Deliver** would create for each app named `@gunesis-game/<app>`, if missing:

- the Worker `cf-infra-<app>`, at `https://cf-infra-<app>.<account subdomain>.workers.dev` followed by the path that the app declares;
- the Google-only Access application `cf-infra-<app>`, before the Worker gets its URL.

It never deletes anything. If one package fails or does not comply, the others are still handled, and the run ends as failed.

## Setup

- **Registry access.** The workflow's own token can list the organisation's packages and read public ones. It may not be allowed to read private ones. If **Deliver** says so, add the repository secret `PACKAGES_TOKEN`: a classic personal access token with only the `read:packages` scope.

Needed before anything can be delivered, in this order:

1. **Cloudflare account and token.** The repository variable `CF_ACCOUNT_ID`, and the secret `CF_INFRA_TOKEN` with these permissions:

   | Permission | Scope | For |
   | --- | --- | --- |
   | Access: Apps and Policies: Edit | account | who may sign in, and to which address |
   | Access: Organizations, Identity Providers, and Groups: Read | account | finding the existing Google sign-in |
   | Zone: Read | `gunesis.net` | finding the domain |
   | Zone Settings: Edit | `gunesis.net` | WebSockets and encryption |
   | Workers Scripts: Edit | account | delivery only, not the setup |

2. **Who may sign in.** The repository secret `ACCESS_USER_EMAILS`: the email addresses, separated by commas, at most 25. Never put them anywhere else, because this repository and its logs are public.
3. **Run Setup Cloudflare.** It stops with an error if something is missing, or if the account has something in the way that it did not create. Otherwise it:
   - turns on WebSockets and HTTPS for the domain, and refuses connections older than TLS 1.2;
   - creates the Google-only policy `cf-infra-apps`;
   - protects `apps.gunesis.net` with Access, with Managed OAuth so that the launcher can sign in;
   - reads everything back to check it.

To add or remove people, change the secret and run the workflow again.

## Develop

Needs Node.js 26, pnpm 12.29.0, and a GitHub token with `read:packages` in your user-level pnpm configuration, never in this repository's `.npmrc`.

```sh
pnpm install
pnpm test
```

To move to a new release of Node.js, change the version in `src/node-release.json` and the hashes, from `https://nodejs.org/dist/v<version>/SHASUMS256.txt`. Do this for every security release.

To support a new contract version, update `@gunesis-game/pnpm-plugin-cf-infra` in `package.json` and adapt `src/host/` to the new interfaces.
