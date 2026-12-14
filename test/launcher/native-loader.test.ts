import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

test('native Node hook strips types inside installed packages without changing resolution', t => {
  const root = mkdtempSync(join(tmpdir(), 'native-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pkg = join(root, 'node_modules', 'fixture');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"type":"module","exports":"./main.ts"}');
  writeFileSync(join(pkg, 'main.ts'), 'import { value } from "./value.mts"; export const result: number = value;');
  writeFileSync(join(pkg, 'value.mts'), 'export const value: number = 42;');
  const entry = join(root, 'entry.mjs');
  writeFileSync(entry, 'import {result} from "fixture"; console.log(result);');
  const loader = join(import.meta.dirname, '../../src/launcher/native-loader.mjs');
  assert.equal(execFileSync(process.execPath, ['--import', pathToFileURL(loader).href, entry], { encoding: 'utf8' }).trim(), '42');
});
