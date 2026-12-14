/** Compare production edges including aliases, optional dependencies and nested versions, ignoring machine paths. */
export class ProductionGraph {
  edges(graph: unknown): string[] {
    if (!Array.isArray(graph) || graph.length !== 1) throw new Error('Expected one installed project');
    const edges = new Set<string>();
    let count = 0;
    const visit = (parent: string, node: unknown, depth: number) => {
      if (++count > 100_000 || depth > 128 || !node || typeof node !== 'object' || Array.isArray(node)) throw new Error('Invalid installed graph');
      for (const field of ['dependencies', 'optionalDependencies']) {
        const children = (node as Record<string, unknown>)[field];
        if (children === undefined) continue;
        if (!children || typeof children !== 'object' || Array.isArray(children)) throw new Error('Invalid installed dependencies');
        for (const [alias, child] of Object.entries(children)) {
          if (typeof child?.version !== 'string') throw new Error('Missing installed version');
          const key = (child.name ?? alias) + '@' + child.version;
          edges.add(JSON.stringify([parent, field, alias, key]));
          visit(key, child, depth + 1);
        }
      }
    };
    visit('.', graph[0], 0);
    if (!edges.size) throw new Error('Empty installed graph');
    return [...edges].sort();
  }
}
