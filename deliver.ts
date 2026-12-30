/** Entry point of `pnpm run deliver`. It only creates the classes and connects them; all logic is in src/. */
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { host } from './scripts/access.ts';
import { assertLiveAdmission } from './scripts/cost-admission.ts';
import { AppInstaller } from './src/app-installer.ts';
import { AppLister } from './src/app-lister.ts';
import { BuildId } from './src/build-id.ts';
import { CloudflareApi } from './src/cloudflare-api.ts';
import { ContractChecker } from './src/contract-checker.ts';
import { Delivery } from './src/delivery.ts';
import { launcherLibraries } from './src/launcher-libraries.ts';
import { LauncherPacker } from './src/launcher-packer.ts';
import { PackageRegistry } from './src/package-registry.ts';
import { PagePlatform } from './src/page-platform.ts';
import { PageSources } from './src/page-sources.ts';
import { Pnpm } from './src/pnpm.ts';
import { ProjectBuilder } from './src/project-builder.ts';
import { Registry } from './src/registry.ts';
import { RelayPlatform } from './src/relay-platform.ts';
import { Report } from './src/report.ts';
import { SiteBuilder } from './src/site-builder.ts';
import { WorkerPacker } from './src/worker-packer.ts';

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } });
if (!values['dry-run']) assertLiveAdmission('PUT', '/workers/scripts/cf-infra');
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`the environment variable ${name} is not set`);
  return value;
};

const sources = join(import.meta.dirname, 'src');
/** Every computer uses the same port, because it is part of the address of each app. */
const port = 4100;
/** The Node.js that pnpm installs on every computer. It must be an LTS release. */
const node = '26.15.0';
const page = `https://${host}`;

const packer = new WorkerPacker(sources);
const platform = (): PagePlatform => {
  const api = new CloudflareApi(required('CF_ACCOUNT_ID'), required('CF_INFRA_TOKEN'), fetch);
  // Where Google sends the browser back to after the user agreed to Drive: the launcher (docs/drive.md#google-drive).
  const drive = { DRIVE_RETURN: `http://127.0.0.1:${port}/drive-connected` };
  const secrets = Object.fromEntries(['GOOGLE_DRIVE_CLIENT_ID', 'GOOGLE_DRIVE_CLIENT_SECRET', 'DRIVE_SEAL_KEY'].map((name) => [name, required(name)]));
  return new PagePlatform(api, packer.pack(), new RelayPlatform(api, packer.pack('relay'), drive, secrets));
};

const contract = dirname(fileURLToPath(import.meta.resolve('@gunesis-game/pnpm-plugin-cf-infra/package.json')));
const pnpm = new Pnpm();
const registry = new Registry(required('GITHUB_REPOSITORY_OWNER'), required('GITHUB_TOKEN'), fetch);
const launcher = await new LauncherPacker(sources, pnpm).pack({ page, port, gracePeriod: 20_000, stun: 'stun:stun.cloudflare.com:3478' });
const settings = readFileSync(join(contract, 'pnpm-workspace.yaml'), 'utf8');
const projects = new ProjectBuilder(new PackageRegistry(registry, launcher), launcher, node, launcherLibraries, page, settings, pnpm);

const delivery = new Delivery(
  registry,
  new AppInstaller(contract, pnpm),
  new ContractChecker(check, wiring),
  new AppLister(port),
  new SiteBuilder(projects, launcher, new PageSources(sources).read()),
  values['dry-run'] ? undefined : platform(),
  new BuildId(import.meta.dirname).compute(),
);

const report = new Report(await delivery.run());
console.log(report.text());
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.markdown());
if (report.failed()) process.exitCode = 1;
