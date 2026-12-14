import { PortableLockfile } from './portable-lockfile.ts';
import type { Release } from './release.ts';

/** Selects only explicitly approved exact releases reported by pnpm's installed graph. */
export class SupportingLibraries {
  readonly #approved: ReadonlyMap<string, Release>;

  constructor(approved: readonly Release[]) {
    const entries = new Map<string, Release>();
    for (const release of approved) {
      if (!/^@gunesis-game\/[a-z0-9][a-z0-9._-]*$/.test(release.name) ||
          !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(release.version) ||
          !/^sha512-[A-Za-z0-9+/]{86}==$/.test(release.integrity)) throw new Error('Invalid supporting library approval');
      const key = release.name + '@' + release.version;
      if (entries.has(key)) throw new Error('Duplicate supporting library approval');
      entries.set(key, Object.freeze({ ...release }));
    }
    this.#approved = entries;
  }

  select(graphs: readonly unknown[], apps: readonly Release[], locks?: ReadonlyMap<string, string>): Release[] {
    const known = new Set(apps.map(app => app.name + '@' + app.version));
    const required = new Map<string, Release>();
    let visited = 0;
    const walk = (node: unknown, depth: number): void => {
      if (depth > 128 || ++visited > 100_000 || !node || typeof node !== 'object' || Array.isArray(node)) throw new Error('Invalid pnpm dependency graph');
      const record = node as Record<string, unknown>;
      for (const field of ['dependencies', 'optionalDependencies']) {
        const dependencies = record[field];
        if (dependencies === undefined) continue;
        if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) throw new Error('Invalid pnpm dependencies');
        for (const [alias, value] of Object.entries(dependencies)) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid pnpm dependency');
          const child = value as Record<string, unknown>;
          const name = typeof child.name === 'string' ? child.name : alias;
          if (name.startsWith('@gunesis-game/') || alias.startsWith('@gunesis-game/')) {
            if (!name.startsWith('@gunesis-game/') || typeof child.version !== 'string') throw new Error('Invalid scoped dependency');
            const key = name + '@' + child.version;
            if (!known.has(key)) {
              const approved = this.#approved.get(key);
              if (!approved) throw new Error('Unapproved supporting library: ' + key);
              required.set(key, approved);
            }
          }
          walk(child, depth + 1);
        }
      }
    };
    for (const graph of graphs) {
      if (!Array.isArray(graph) || graph.length !== 1) throw new Error('Expected one pnpm project');
      walk(graph[0], 0);
    }
    // pnpm omits incompatible optional dependencies from the host's installed graph.
    // Only exact approved resolutions may extend that graph for another OS or CPU.
    if (locks) {
      const approved = [...this.#approved.values(), ...apps];
      const resolved = new Set<string>();
      for (const app of apps) {
        const source = locks.get(app.name);
        if (!source) throw new Error('Missing app lockfile');
        new PortableLockfile().convert(source, approved, app, release => {
          const key = release.name + '@' + release.version;
          resolved.add(key);
          if (!known.has(key)) required.set(key, release);
        });
      }
      for (const key of required.keys()) {
        if (!resolved.has(key)) throw new Error('Installed dependency missing from lockfiles: ' + key);
      }
    }
    return [...required.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  }
}
