/** Entry point of `pnpm run deliver`. It only creates the classes and connects them; all logic is in src/. */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { snapshot } from './scripts/package-snapshot.ts';
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { host } from './scripts/access.ts';
import { assertLiveAdmission } from './scripts/cost-admission.ts';
import { AppInstaller } from './src/app-installer.ts';
import { AppPacker } from './src/app-packer.ts';
import { BuildId } from './src/build-id.ts';
import { CloudflareApi } from './src/cloudflare-api.ts';
import { ContractChecker } from './src/contract-checker.ts';
import { Delivery } from './src/delivery.ts';
import { NativeBootstrap } from './src/native-bootstrap.ts';
import { LauncherArchive } from './src/launcher-archive.ts';
import { LauncherPacker } from './src/launcher-packer.ts';
import node from './src/node-release.json' with { type: 'json' };
import { PagePlatform } from './src/page-platform.ts';
import { PageSources } from './src/page-sources.ts';
import { Registry } from './src/registry.ts';
import { RetainedLockfiles } from './src/retained-lockfiles.ts';
import historicalLocks from './src/retained-lockfiles.json' with { type: 'json' };
import { RetainedReleases } from './src/retained-releases.ts';
import retained from './src/retained-releases.json' with { type: 'json' };
import { RegistryRehearsal } from './src/registry-rehearsal.ts';
import { RegistryAssetPlan } from './src/registry-asset-plan.ts';
import { RelayPlatform } from './src/relay-platform.ts';
import { Report } from './src/report.ts';
import { SupportingLibraries } from './src/supporting-libraries.ts';
import libraries from './src/supporting-libraries.json' with { type: 'json' };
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

/** The computer that runs the central app. */
const hostKey = process.env.HOST_KEY ?? '';

const packer = new WorkerPacker(sources);
const platform = (): PagePlatform => {
  const api = new CloudflareApi(required('CF_ACCOUNT_ID'), required('CF_INFRA_TOKEN'), fetch);
  return new PagePlatform(api, packer.pack(), new RelayPlatform(api, packer.pack('relay'), hostKey));
};

let verified = false;
const delivery = new Delivery(
  new Registry(required('GITHUB_REPOSITORY_OWNER'), required('GITHUB_TOKEN'), fetch),
  new AppInstaller(dirname(fileURLToPath(import.meta.resolve('@gunesis-game/pnpm-plugin-cf-infra/package.json')))),
  new ContractChecker(check, wiring),
  new AppPacker(port, hostKey),
  new SiteBuilder(new LauncherPacker(sources).pack({ page: `https://${host}`, port }), node, new PageSources(sources).read()),
  values['dry-run'] ? undefined : platform(),
  new BuildId(import.meta.dirname).compute() + hostKey,
  values['dry-run'] ? async (releases, supporting, lockfiles, graphs) => {
    const directory = await mkdtemp(join(tmpdir(), 'cf-infra-registry-'));
    try {
      const archive = await new LauncherArchive(join(sources, 'launcher')).pack();
      const bootstraps = await new NativeBootstrap(join(sources, 'bootstrap')).build(archive.bytes, archive.version);
      console.log('Built native bootstrap candidates: %d bytes', Object.values(bootstraps).reduce((sum, value) => sum + Buffer.byteLength(value), 0));
      const result = await snapshot(releases, 'https://packages.gunesis.net', join(directory, 'assets'), required('GITHUB_TOKEN'), fetch, supporting, lockfiles, archive, new RetainedReleases(retained), new RetainedLockfiles(historicalLocks));
      const assets = new RegistryAssetPlan();
      await assets.read(join(directory, 'assets'));
      const catalogue = await assets.verify(releases, archive.bytes);
      const replay = await new RegistryRehearsal().run(assets, join(directory, 'replay'), catalogue, graphs);
      console.log('Frozen installs verified: %d apps, %d metadata files, %d archives', replay.apps, replay.metadata, replay.archives);
      verified = true;
      console.log('Validated registry snapshot: %d files, %d bytes; asset manifest %s', result.files, result.bytes, assets.digest);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  } : undefined,
  new SupportingLibraries(libraries),
);

const outcomes = await delivery.run();
const report = new Report(outcomes);
console.log(report.text());
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.markdown());
if (report.failed()) process.exitCode = 1;
if (values['dry-run'] && !verified && !report.failed()) {
  if (!outcomes.some(o => o.status === 'not an app') || outcomes.some(o => o.status === 'compliant')) {
    throw new Error('No registry snapshot verified. Check package visibility and approvals.');
  }
  console.log('Registry app replay skipped: visible packages contain no compliant applications.');
}
