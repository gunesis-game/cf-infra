import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { ModuleCollector } from '../src/module-collector.ts';
import { Fixtures } from './fixtures.ts';

/** Collects an app that was installed with its dependency, after adding a line to one of the two. */
async function collect(t: TestContext, where: 'app' | 'dependency', line: string): Promise<Map<string, string>> {
  const fixtures = new Fixtures(t);
  const { root, packageDir } = await fixtures.installed(where === 'app' ? `${line}\n${fixtures.app}` : undefined);
  const extra = { 'old.cjs': '', 'data.json': '{}' };
  if (where === 'app') fixtures.write(join(packageDir, 'src'), extra);
  else fixtures.write(join(root, 'node_modules/@gunesis-game/lib'), { ...extra, 'suffix.js': `${line}\nexport const suffix = '!';\n` });
  const modules = new Map<string, string>();
  new ModuleCollector(modules, root, 'app').add(join(packageDir, 'src/app.ts'));
  return modules;
}

const refused: [string, RegExp][] = [
  ["import './old.cjs';", /not an ES module/],
  ["import data from './data.json' with { type: 'json' };", /with attributes/],
  ["await import('./data.json', { with: { type: 'json' } });", /uses import\(\)/],
  ["import { env } from 'cloudflare:workers';", /must not contain Cloudflare code/],
  ["import './missing.js';", /cannot be resolved|ENOENT/],
  ["import 'not-installed';", /imports "not-installed", which cannot be resolved/],
  ["await import('cloudflare:workers');", /uses import\(\)/],
  ["// Loaded later.\nimport /* why */ ('./suffix.js');", /uses import\(\)/],
  ["const all = [...import('./suffix.js')];", /uses import\(\)/],
  ["const text = `${import('./suffix.js')}`;", /uses import\(\)/],
  ['const = 1;', /./],
];

for (const where of ['app', 'dependency'] as const) {
  test(`refuses what cannot be delivered in the ${where}`, async (t) => {
    // The contract already refuses the others in an app itself.
    for (const [line, expected] of where === 'app' ? refused.slice(0, 3) : refused) await assert.rejects(collect(t, where, line), expected, line);
  });
}

test('accepts text that only looks like a dynamic import', async (t) => {
  const modules = await collect(t, 'app', `// import('a')
/* import('b') */
const loader = { text: "import('c')", pattern: /import('d')/, template: \`import('e')\`, url: import.meta.url };`);
  assert.ok(modules.size > 1);
});

test('handles circular imports and leaves equal text in strings alone', async (t) => {
  const fixtures = new Fixtures(t);
  const root = fixtures.dir({
    'a.ts': "import { b } from './b.ts';\nexport const a: string = './b.ts';\nexport const both = () => a + b();\n",
    'b.ts': "import { a } from './a.ts';\nexport const b = (): string => a;\n",
  });
  const modules = new Map<string, string>();
  const main = new ModuleCollector(modules, root, 'app').add(join(root, 'a.ts'));
  assert.deepEqual([...modules.keys()].sort(), ['app/a.ts.js', 'app/b.ts.js']);
  const dir = fixtures.dir({ 'package.json': '{"type":"module"}', ...Object.fromEntries(modules) });
  assert.equal((await import(pathToFileURL(join(dir, main)).href)).both(), './b.ts./b.ts');
});
