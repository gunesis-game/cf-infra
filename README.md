# cf-infra

Provisioning, continuous integration and delivery to Cloudflare for the organisation's applications.

Applications are npm packages that follow the contract of [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) and contain no Cloudflare code. This repository finds them in GitHub Packages, checks them against that contract, and publishes them as a static registry, from which pnpm installs them. They run on the users' own computers. How it works, and what the contract does not cover yet: [docs/delivery.md](docs/delivery.md). cf-infra only finds out who is signed in. What a user may do, and how data is kept, is decided in the packages of authors: [who owns what](docs/delivery.md#who-owns-what).

> **Only the page and the relay may be uploaded to Cloudflare.** The owner approved those two Workers. Every other write that can lead to usage is refused until account-wide ceilings can be enforced. There is no flag to override this. See [docs/cost-admission.md](docs/cost-admission.md).

## Workflows

| Workflow | Runs | What it does |
| --- | --- | --- |
| **CI** (`ci.yml`) | pull requests, pushes to `main`, weekly | Checks the toolchain, runs the tests and audits dependencies. Runs the bootstrap scripts on Windows and Linux, with the real downloads of pnpm and Node.js. Has no Cloudflare credentials. |
| **Deliver** (`deliver.yml`) | daily, on pushes to `main` that change the delivery code, and by hand | Scans the registry, checks every app, and makes the page and the registry. Uploads it only when started by hand with the input `publish`. |
| **Cloudflare cost preflight** (`cost-preflight.yml`) | by hand | Read-only report of resources, usage and billing. Never changes anything, and never opens cost admission. |
| **Setup Cloudflare** (`setup-cloudflare.yml`) | by hand | Prepares the domain, who may sign in, and Cloudflare Access in front of the address. Has no inputs, see [Setup](#setup). Uploads no Worker, and only changes what differs. |

Everything is under the domain `gunesis.net`. There is one address, `apps.gunesis.net`, for the page, the registry and the relay. Everyone in `ACCESS_USER_EMAILS` may sign in.

With `publish`, **Deliver** uploads what differs:

- the Worker `cf-infra`, with static files: the page, the bootstrap scripts, and the [registry](docs/delivery.md#the-registry) with the launcher and the apps;
- that Worker at `apps.gunesis.net`, and nowhere else;
- the Worker `cf-infra-relay`, with the [relay](docs/relay.md#how-it-works) and without an address, and the secrets of [Google Drive](docs/drive.md#google-drive). Its storage has the manifest of [Drive](docs/drive.md).

It never changes anything of Access, and never deletes a Worker. If one package fails or does not comply, the others are still handled, users keep the version that they have, and the run ends as failed. Details: [docs/delivery.md](docs/delivery.md). How apps run: [docs/launcher.md](docs/launcher.md). How they send messages: [docs/relay.md](docs/relay.md). How they keep files: [docs/drive.md](docs/drive.md).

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
3. **Which programs on the internet may have users sign in**, if any, to [send to a channel](docs/relay.md#sending-over-http). The repository secret `ACCESS_RETURN_ADDRESSES`: the exact `https` addresses where each program wants users back after the sign-in, separated by commas. Its documentation says which. Programs on the user's own computer need none.
4. **Google Drive**, for the [channel `drive`](docs/drive.md#secrets-and-setup). A Google OAuth client of the type web application, whose only return address is `http://127.0.0.1:4100/drive-connected`, with the Drive API turned on, and the people of `ACCESS_USER_EMAILS` as test users. The repository secrets `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, and `DRIVE_SEAL_KEY` (32 random bytes in base64). **Deliver** gives them only to `cf-infra-relay`, as secrets.
5. **Run Setup Cloudflare.** It stops with an error if something is missing, or if the account has something in the way that it did not create. Otherwise it:
   - turns on WebSockets and HTTPS for the domain, and refuses connections older than TLS 1.2;
   - creates the Google-only policy `cf-infra-apps`;
   - protects `apps.gunesis.net` with Access, with Managed OAuth so that the launcher can sign in;
   - protects `apps.gunesis.net/channels/*` in the same way, for [programs that send to a channel](docs/relay.md#sending-over-http);
   - reads everything back to check it.

To add or remove people or programs, change the secret and run the workflow again.

## Develop

Needs Node.js 26, pnpm 12.29.0, and a GitHub token with `read:packages` in your user-level pnpm configuration, never in this repository's `.npmrc`.

```sh
pnpm install
pnpm test
```

To move to a new release of Node.js, change `node` in `deliver.ts`. Do this for every security release. The pnpm of users is in both scripts in `src/bootstrap/`, with the hashes from its release page.

To support a new contract version, update `@gunesis-game/pnpm-plugin-cf-infra` in `package.json` and adapt `src/launcher/app/` to the new interfaces.
