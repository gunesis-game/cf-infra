import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Registry } from '../src/registry.ts';

const versions = { '1.1.0': { dist: { integrity: 'sha512-x' } } };
const right = { 'dist-tags': { latest: '1.1.0' }, versions };
const [without, old] = [{ 'dist-tags': {}, versions }, { 'dist-tags': { latest: '1.0.0' }, versions }];

/** A registry that gives these answers in turn, and then keeps giving the last one. */
const answering = (...answers: object[]) => {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    return Response.json(answers[Math.min(asked.length, answers.length) - 1]);
  };
  return { asked, registry: new Registry('Gunesis-Game', 'token', fetcher as typeof fetch, 0) };
};

test('reads a package again when "latest" is missing or no longer there', async () => {
  const { asked, registry } = answering(without, old, right);
  assert.deepEqual(await registry.release('@gunesis-game/demo'), { name: '@gunesis-game/demo', version: '1.1.0', integrity: 'sha512-x' });
  assert.equal(asked.length, 3);
});

test('reads a package once when the answer is right', async () => {
  const { asked, registry } = answering(right);
  await registry.release('@gunesis-game/demo');
  assert.equal(asked.length, 1);
});

test('gives up on a package that never gets a "latest"', async () => {
  const { asked, registry } = answering(without);
  await assert.rejects(registry.release('@gunesis-game/demo'), /has no version "latest" of @gunesis-game\/demo/);
  assert.equal(asked.length, 5);
});
