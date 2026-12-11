# AGENTS.md

Guidance for AI coding agents (Claude Code, Codex, Copilot, etc.) working in this repository.

## Project overview

`cf-infra` provisions, configures and deploys Cloudflare resources using **GitHub Actions workflows** that call the **Cloudflare API** directly. The workflows in `.github/workflows/` are the product: there is no application code to build locally.

Typical responsibilities of the workflows:

- **Provision** – create Cloudflare resources (zones, DNS records, Workers, KV namespaces, D1 databases, R2 buckets, Pages projects, etc.).
- **Setup** – configure those resources (settings, routes, bindings, rules, access policies).
- **Deploy** – publish code/content to the provisioned resources.

## Authentication and secrets

- The Cloudflare API token is stored as the GitHub Actions secret **`CF_INFRA_TOKEN`**.
- In the Cloudflare dashboard this token is named **`cf-infra`** (an account API token, under Manage Account → Account API Tokens).
- Use it in workflows as `${{ secrets.CF_INFRA_TOKEN }}`, sent as `Authorization: Bearer <token>` to `https://api.cloudflare.com/client/v4/`.
- If a workflow needs a permission the token does not have, say which permission is missing; changing the token's scopes is done by a human in the Cloudflare dashboard.

### Secret-handling rules

- Never hard-code the token or any other credential in workflows, scripts, docs or commit messages.
- Never `echo`/print the token or full API responses that might contain secrets; mask any derived sensitive values with `::add-mask::`.
- Never commit `.env` files or other local credential files.

## Workflow conventions

- Workflows live in `.github/workflows/*.yml`, one concern per workflow (e.g. `provision-*.yml`, `setup-*.yml`, `deploy-*.yml`).
- Prefer `workflow_dispatch` (with typed `inputs`) for provisioning and setup; deploy workflows may also trigger on `push` to `main`.
- Make every step **idempotent**: look the resource up first (GET/list), create it only if missing, update it only if it differs. Re-running a workflow must be safe.
- Check API results: Cloudflare responses carry `"success": true|false` and an `errors` array. Fail the step (`exit 1`) when `success` is not `true`, printing only the `errors`/`messages`, never headers.
- Use `curl --fail-with-body -sS` plus `jq` for API calls, or the official `cloudflare/wrangler-action` where Wrangler is the better tool (Workers/Pages deploys). Pin third-party actions to a version tag or SHA.
- Keep the Cloudflare account ID and other non-secret identifiers in workflow `env:` or repository **variables** (`vars.*`), not in secrets.
- Set the least `permissions:` the workflow needs (usually `contents: read`).
- Use `concurrency:` groups on deploy workflows so two deploys of the same target can't run at once.
- Destructive operations (deleting zones, records, buckets, databases) need an explicit `workflow_dispatch` input to confirm and should never run on `push`.

## Making changes

- Look up endpoints in the Cloudflare API docs (https://developers.cloudflare.com/api/) rather than guessing paths or payloads.
- Validate workflow YAML (e.g. with `actionlint`) before committing when it is available.
- Keep `README.md` up to date with the list of workflows, their inputs and what they create.
