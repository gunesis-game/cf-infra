# cf-infra

Provisioning, continuous integration and delivery to Cloudflare for the organisation's applications.

Applications are npm packages that follow the contract of [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) and contain no Cloudflare code. This repository finds them in GitHub Packages, checks them against that contract, and packs them for a page from which users get them. They run on the users' own computers. How it works, and what the contract does not cover yet: [docs/delivery.md](docs/delivery.md). cf-infra only finds out who is signed in. What a user may do, and how data is kept, is decided in the packages of authors: [who owns what](docs/delivery.md#who-owns-what).

> **Only the page and the relay may be uploaded to Cloudflare.** The owner approved those two Workers. Every other write that can lead to usage is refused until account-wide ceilings can be enforced. There is no flag to override this. See [docs/cost-admission.md](docs/cost-admission.md).

## Workflows

| Workflow | Runs | What it does |
| --- | --- | --- |
| **CI** (`ci.yml`) | pull requests, pushes to `main`, weekly | Checks the toolchain, runs the tests and audits dependencies. Same-repository pull requests also dry-run delivery with read-only GitHub Packages access. Runs the bootstrap scripts on Windows and Linux, including fresh and repeat installs with standalone pnpm 12.29.0 and Node 26.15.0. Has no Cloudflare credentials. |
| **Deliver** (`deliver.yml`) | daily, on pushes to `main` that change the delivery code, and by hand | Scans the registry, checks and packs every app, and makes the page. Uploads it only when started by hand with the input `publish`. |
| **Cloudflare cost preflight** (`cost-preflight.yml`) | by hand | Read-only report of resources, usage and billing. Never changes anything, and never opens cost admission. |
| **Setup Cloudflare** (`setup-cloudflare.yml`) | by hand | Prepares the domain, who may sign in, and Cloudflare Access in front of the address. Has no inputs, see [Setup](#setup). Uploads no Worker, and only changes what differs. |

Everything is, or will be, under the domain `gunesis.net`. There is one address, `apps.gunesis.net`, for the page, the apps and the relay. Everyone in `ACCESS_USER_EMAILS` may sign in.

With `publish`, **Deliver** uploads what differs:

- the Worker `cf-infra`, with the page, the launcher, the apps and the scripts that install them as static files;
- that Worker at `apps.gunesis.net`, and nowhere else;
- the Worker `cf-infra-relay`, with the [relay](docs/data-relay.md#the-relay) and without an address. The repository variable `HOST_KEY` says [which computer is its host](docs/data-relay.md#which-computer-is-the-host). It is only needed for a central app: without it, delivery publishes none, and the relay accepts no computer.

It never changes anything of Access, and never deletes a Worker. If one package fails or does not comply, the others are still handled, users keep the version that they have, and the run ends as failed. Details: [docs/delivery.md](docs/delivery.md). How apps run: [docs/data-relay.md](docs/data-relay.md).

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

To support a new contract version, update `@gunesis-game/pnpm-plugin-cf-infra` in `package.json` and adapt `src/launcher/app/` to the new interfaces.
