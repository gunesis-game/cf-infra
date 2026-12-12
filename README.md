# cf-infra

Continuous integration and delivery to Cloudflare for the organisation's applications.

Applications are npm packages that follow the contract of [cf-infra-app](https://github.com/gunesis-game/cf-infra-app) and contain no Cloudflare code. This repository finds them in GitHub Packages, checks them against that contract, provisions what they need, and delivers each one as its own Worker. How it works, and what the contract does not cover yet: [docs/delivery.md](docs/delivery.md).

## Workflows

| Workflow | Runs | What it does |
| --- | --- | --- |
| **Deliver** (`deliver.yml`) | daily, on pushes to `main` that change the delivery code, and by hand | Scans the registry and delivers every compliant package whose latest version is not deployed yet |
| **CI** (`ci.yml`) | pull requests and pushes to `main` | Runs the tests; has no Cloudflare credentials |

**Deliver** has one input, `dry-run` (default: on). A dry run scans, checks and builds, but never contacts Cloudflare.

For each app named `@gunesis-game/<app>`, **Deliver** creates, if missing:

- the KV namespace `cf-infra-<app>`;
- the Worker `<app>`, at `https://<app>.<account subdomain>.workers.dev`;
- the Access application `cf-infra: <app>`, created before the Worker gets its URL.

It never deletes anything. If one package fails or does not comply, the others are still delivered, and the run ends as failed.

## Setup

Once, by a person:

1. **Who may sign in.** In Cloudflare Zero Trust, create a *reusable* Access policy named exactly `cf-infra apps`, with the action *Allow*. Nothing is uploaded until it exists.
2. **Cloudflare token.** The repository secret `CF_INFRA_TOKEN` needs these account permissions: *Workers Scripts: Edit*, *Workers KV Storage: Edit*, and *Access: Apps and Policies: Edit*.
3. **Cloudflare account.** The repository variable `CF_ACCOUNT_ID`.
4. **Registry access.** The workflow's own token may not be allowed to list the organisation's packages, or to read private ones. If a run says so, add the repository secret `PACKAGES_TOKEN`: a classic personal access token with only the `read:packages` scope.

## Develop

Needs Node.js 26, pnpm 12, and a GitHub token with `read:packages` in your user-level pnpm configuration.

```sh
pnpm install
pnpm run test
```

To support a new contract version, update `@gunesis-game/pnpm-plugin-cf-infra` in `package.json` and adapt `src/host/` to the new interfaces. Every app is then checked and delivered again.
