import { SourceTextModule } from 'node:vm';
import { join, posix } from 'node:path';
import { ModulePolicy } from './module-policy.ts';
import type { WorkerCode } from './worker-code.ts';

/** Collects the modules of a Worker of ours. */
export class WorkerPacker {
  readonly #sourceDir: string;

  /** Takes the `src` folder of this repository. */
  constructor(sourceDir: string) {
    this.#sourceDir = sourceDir;
  }

  /** `worker` is the one behind the page, and `relay` the one that has the relay. */
  pack(name: 'worker' | 'relay' = 'worker'): WorkerCode {
    const modules = new Map<string, string>();
    const policy = new ModulePolicy(this.#sourceDir, (path, source, imports) => {
      const expected = new Set<string>();
      for (const [specifier, resolved] of imports) {
        const relative = posix.relative(posix.dirname(this.#name(path)), this.#name(resolved));
        const target = resolved.startsWith('node:') ? resolved : relative.startsWith('.') ? relative : './' + relative;
        expected.add(target);
        if (target !== specifier) source = this.#replace(source, specifier, target);
      }
      const actual = new Set(new SourceTextModule(source).moduleRequests.map(({ specifier }) => specifier));
      if (actual.symmetricDifference(expected).size) throw new Error('Unexpected Worker imports after linking');
      modules.set(this.#name(path), source);
    });
    const main = this.#name(policy.check(join(this.#sourceDir, name, 'main.ts')));
    return { main, modules };
  }

  #name(path: string): string {
    return 'code/' + path.replace(/\.m?ts$/, '$&.js');
  }

  #replace(code: string, specifier: string, target: string): string {
    const pattern = new RegExp(`(\\bfrom\\s*|\\bimport\\s*)(["'])${RegExp.escape(specifier)}\\2`, 'g');
    return code.replace(pattern, (_match, keyword: string, quote: string) => `${keyword}${quote}${target}${quote}`);
  }
}
