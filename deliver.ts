/** Entry point of `pnpm run deliver`. It only creates the classes and connects them; all logic is in src/. */
import { appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { check, wiring } from '@gunesis-game/pnpm-plugin-cf-infra/pnpmfile.mjs';
import { assertLiveAdmission } from './scripts/cost-admission.ts';
import { AppInstaller } from './src/app-installer.ts';
import { BuildId } from './src/build-id.ts';
import { CloudflareApi } from './src/cloudflare-api.ts';
import { ContractChecker } from './src/contract-checker.ts';
import { Delivery } from './src/delivery.ts';
import { Registry } from './src/registry.ts';
import { Report } from './src/report.ts';
import { WorkerBuilder } from './src/worker-builder.ts';
import { WorkerPlatform } from './src/worker-platform.ts';

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean', default: false } } });
if (!values['dry-run']) assertLiveAdmission('worker-upload');
const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`the environment variable ${name} is not set`);
  return value;
};

const platform = values['dry-run']
  ? undefined
  : new WorkerPlatform(new CloudflareApi(required('CF_ACCOUNT_ID'), required('CF_INFRA_TOKEN'), fetch), 'cf-infra-apps');

const delivery = new Delivery(
  new Registry(required('GITHUB_REPOSITORY_OWNER'), required('GITHUB_TOKEN'), fetch),
  new AppInstaller(dirname(fileURLToPath(import.meta.resolve('@gunesis-game/pnpm-plugin-cf-infra/package.json')))),
  new ContractChecker(check, wiring),
  new WorkerBuilder(join(import.meta.dirname, 'src/host')),
  platform,
  new BuildId(import.meta.dirname).compute(),
);

const report = new Report(await delivery.run());
console.log(report.text());
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report.markdown());
if (report.failed()) process.exitCode = 1;
