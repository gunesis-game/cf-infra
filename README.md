# cf-infra

Provisioning, continuous integration and delivery to Cloudflare for the organisation's applications.

Applications are npm packages that follow the contract of [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) and contain no Cloudflare code. This repository finds them in GitHub Packages, checks them against that contract and builds each one as its own Worker. How it works, and what the contract does not cover yet: [docs/delivery.md](docs/delivery.md).

> **Nothing is uploaded to Cloudflare yet.** Every live write of a Worker or domain is refused until account-wide usage ceilings can be enforced. There is no flag to override this. See [docs/cost-admission.md](docs/cost-admission.md).

## Workflows

| Workflow | Runs | What it does |
| --- | --- | --- |
| **CI** (`ci.yml`) | pull requests, pushes to `main`, weekly | Checks the toolchain, runs the tests and audits dependencies. Has no Cloudflare credentials. |
| **Deliver** (`deliver.yml`) | daily, on pushes to `main` that change the delivery code, and by hand | Scans the registry, and checks and builds every app. The job that uploads is disabled by cost admission. |
| **Cloudflare cost preflight** (`cost-preflight.yml`) | by hand | Read-only report of resources, usage and billing. Never changes anything, and never opens cost admission. |
| **Setup Access policy** (`setup-access-policy.yml`) | by hand | Creates a reusable, Google-only Allow policy. Inputs: `name` (prefix `cf-infra-`) and `emails` (explicit, comma-separated). Refuses to change an existing policy. |
| **Setup Access app** (`setup-access-app.yml`) | by hand | Creates an Access application for a hostname. Inputs: `name`, `hostname` and an existing `policy`. Refuses conflicting applications. |
| **Setup protected Worker domain** (`setup-worker-domain.yml`) | disabled by cost admission | Attaches a hostname to a Worker. Inputs: `worker`, `hostname`, `policy`, `zone_id` and `confirm`. Does not accept the Workers that **Deliver** builds yet, see [docs/delivery.md](docs/delivery.md#custom-domains). |

Once cost admission exists, **Deliver** creates for each app named `@gunesis-game/<app>`, if missing:

- the KV namespace `cf-infra-<app>`;
- the Worker `cf-infra-<app>`, at `https://cf-infra-<app>.<account subdomain>.workers.dev`;
- the Google-only Access application `cf-infra-<app>`, before the Worker gets its URL.

It never deletes anything. If one package fails or does not comply, the others are still handled, and the run ends as failed.

## Setup

- **Registry access.** The workflow's own token may not be allowed to list the organisation's packages, or to read private ones. If **Deliver** says so, add the repository secret `PACKAGES_TOKEN`: a classic personal access token with only the `read:packages` scope.

Only needed for live delivery:

- **Who may sign in.** Run **Setup Access policy** with the name `cf-infra-apps` and the approved email addresses.
- **Cloudflare account and token.** The repository variable `CF_ACCOUNT_ID`, and the secret `CF_INFRA_TOKEN` with the account permissions *Workers Scripts: Edit*, *Workers KV Storage: Edit*, and *Access: Apps and Policies: Edit*, plus read access to Access identity providers.

## Develop

Needs Node.js 26, pnpm 12.29.0, and a GitHub token with `read:packages` in your user-level pnpm configuration, never in this repository's `.npmrc`.

```sh
pnpm install
pnpm test
```

To support a new contract version, update `@gunesis-game/pnpm-plugin-cf-infra` in `package.json` and adapt `src/host/` to the new interfaces.
