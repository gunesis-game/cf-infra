import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProductionGraph } from '../src/production-graph.ts';

test('compare nested optional dependencies and aliases independently of project paths', () => {
  const graph = new ProductionGraph();
  const sample = (path: string, version: string) => [{ path, dependencies: {
    demo: { version: '1.0.0', dependencies: {
      indirect: { version: '1.2.3', optionalDependencies: { alias: { name: 'library', version } } },
    } },
  } }];
  const expected = graph.edges(sample('/original', '4.5.6'));
  assert.deepEqual(graph.edges(sample('/replay', '4.5.6')), expected);
  assert.notDeepEqual(graph.edges(sample('/replay', '4.5.7')), expected);
  const changed: any = sample('/replay', '4.5.6');
  changed[0].dependencies.demo.dependencies.indirect.optionalDependencies = {};
  assert.notDeepEqual(graph.edges(changed), expected);
  assert.throws(() => graph.edges([{}]), /Empty/);
});
