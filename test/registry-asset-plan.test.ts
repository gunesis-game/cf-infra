import { registryHeaders } from '../scripts/registry-headers.ts';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { RegistryAssetPlan } from '../src/registry-asset-plan.ts';

test('plans binary registry assets deterministically and uploads only requested hashes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-plan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'tarballs'));
  const bytes = Buffer.from([0, 255, 13, 10, 128]);
  await writeFile(join(root, 'tarballs', 'app.tgz'), bytes);
  await writeFile(join(root, 'catalogue.json'), '[]');
  await writeFile(join(root, '_headers'), registryHeaders);
  const plan = new RegistryAssetPlan();
  await plan.read(root);
  assert.equal(Object.keys(plan.manifest).length, 2);
  assert.equal(plan.bytes, bytes.length + 2);
  const hash = plan.manifest['/tarballs/app.tgz'].hash;
  const form = plan.bucket([hash]);
  assert.equal(await (form.get(hash) as Blob).text(), bytes.toString('base64'));
  assert.equal([...form.keys()].length, 1);
  assert.throws(() => plan.bucket(['unknown']));
  assert.throws(() => plan.bucket([hash, hash]));
  const second = new RegistryAssetPlan();
  await second.read(root);
  assert.equal(second.digest, plan.digest);
  await writeFile(join(root, '_headers'), '/*\n  Cache-Control: public\n');
  await assert.rejects(new RegistryAssetPlan().read(root), /cache policy/);
});

test('rejects oversized assets before uploading', async t => {
  const root = await mkdtemp(join(tmpdir(), 'registry-ceiling-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'catalogue.json'), '[]');
  await writeFile(join(root, 'large.tgz'), Buffer.alloc(5 * 1024 * 1024 + 1));
  await assert.rejects(new RegistryAssetPlan().read(root), /ceiling/);
});
