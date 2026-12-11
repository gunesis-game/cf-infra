# cf-infra

Cloudflare infrastructure and the Gunesis application Kernel.

## Development

Use Node.js 26 and pnpm 12 exclusively. See [AGENTS.md](AGENTS.md) and the [architecture](docs/plugin-architecture.md).

The first implementation slice contains the platform-neutral contract v1 and runtime registration validators. The Kernel package is private until its runtime and release process are complete.

Run `pnpm run check:toolchain` and `pnpm test` with the required toolchain.

## Infrastructure workflows

None yet. No Cloudflare resources are provisioned by this implementation slice.
