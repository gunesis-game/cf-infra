# cf-infra

Cloudflare infrastructure and the Gunesis application Kernel.

## Development

Use Node.js 26 and pnpm 12.29.0 exclusively. See [AGENTS.md](AGENTS.md) and the [architecture](docs/plugin-architecture.md).

The workspace contains the contract v1 runtime validators and initial pnpm security policy. The packages remain private until their runtime and release process are complete.

The initial dependency policy requires a seven-day minimum release age for external dependencies, disallows trust downgrades, blocks exotic transitive dependencies, and requires explicit build approval. No dependency builds are currently approved.

Run `pnpm run check:toolchain` and `pnpm test`.

## Workflows

- CI: checks the toolchain, installs dependencies, runs tests and audits dependencies. Until the initial lockfile is generated and committed, CI generates it on the runner; subsequent installs use the frozen lockfile.

No Cloudflare resources are provisioned yet.
