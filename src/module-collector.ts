import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin, stripTypeScriptTypes } from 'node:module';
import { dirname, extname, join, posix, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SourceTextModule } from 'node:vm';

/**
 * Collects a file and everything it imports as separate ES modules for a Worker, without a bundler.
 * Types are stripped by Node, and V8 parses the modules to find their imports, but nothing is run.
 */
export class ModuleCollector {
  readonly #modules: Map<string, string>;
  readonly #root: string;
  readonly #prefix: string;

  /** Adds to the given modules. Every file must be inside the root, and is named after its path in it. */
  constructor(modules: Map<string, string>, root: string, prefix: string) {
    this.#modules = modules;
    this.#root = realpathSync(root);
    this.#prefix = prefix;
  }

  /** Returns the name of the file's module. */
  add(file: string): string {
    const path = realpathSync(file);
    const name = this.#name(path);
    if (this.#modules.has(name)) return name;
    this.#modules.set(name, ''); // Imports may be circular.
    this.#modules.set(name, this.#link(path, name, this.#read(path)));
    return name;
  }

  #name(path: string): string {
    const inside = relative(this.#root, path);
    if (inside.startsWith('..') || inside.includes(':')) throw new Error(`${path} is outside ${this.#root}`);
    const clean = inside.split(sep).join('/').replace(/[^\w./@-]/g, '_').replace(/\.m?ts$/, '$&.js');
    return `${this.#prefix}/${clean}`;
  }

  #read(path: string): string {
    const source = readFileSync(path, 'utf8');
    const type = extname(path);
    if (type === '.ts' || type === '.mts') return stripTypeScriptTypes(source);
    if (type === '.mjs' || (type === '.js' && this.#isModule(path))) return source;
    throw new Error(`${this.#label(path)} is not an ES module; only ESM code can be delivered`);
  }

  #isModule(path: string): boolean {
    for (let dir = dirname(path); dir.startsWith(this.#root); dir = dirname(dir)) {
      const manifest = join(dir, 'package.json');
      if (existsSync(manifest)) return JSON.parse(readFileSync(manifest, 'utf8')).type === 'module';
    }
    return false;
  }

  /** Points every import at the name of the module it resolves to. */
  #link(path: string, name: string, source: string): string {
    this.#refuseDynamicImports(source, path);
    let code = source;
    const expected = new Set<string>();
    for (const { specifier, attributes } of this.#parse(source, path).moduleRequests) {
      if (Object.keys(attributes).length > 0) throw new Error(`${this.#label(path)} imports "${specifier}" with attributes, which is not supported`);
      const target = this.#target(specifier, path, name);
      expected.add(target);
      if (target !== specifier) code = this.#replace(code, specifier, target);
    }
    const actual = new Set(this.#parse(code, path).moduleRequests.map(({ specifier }) => specifier));
    if (actual.symmetricDifference(expected).size > 0) throw new Error(`the imports of ${this.#label(path)} could not be rewritten`);
    return code;
  }

  /** V8 only reports static imports, so a dynamic one would reach the Worker unchecked and with the wrong name. */
  #refuseDynamicImports(source: string, path: string): void {
    this.#parse(source, path);
    const calls = /(?<![\w$#]|(?<!\.)\.)import(?=(?:\s|\/\*[\s\S]*?\*\/|\/\/.*)*\()/g;
    for (const { index } of source.matchAll(calls)) {
      const end = index + 'import'.length;
      // A stray character is harmless in a string or comment, and a syntax error in code.
      if (!this.#parses(`${source.slice(0, end)}@${source.slice(end)}`)) {
        throw new Error(`${this.#label(path)} uses import(), which is not supported; only use static imports`);
      }
    }
  }

  #parses(code: string): boolean {
    try {
      new SourceTextModule(code);
      return true;
    } catch {
      return false;
    }
  }

  #target(specifier: string, path: string, name: string): string {
    if (specifier.startsWith('cloudflare:')) throw new Error(`${this.#label(path)} imports "${specifier}"; an app must not contain Cloudflare code`);
    if (isBuiltin(specifier)) return specifier.startsWith('node:') ? specifier : `node:${specifier}`;
    let imported: string;
    try {
      imported = this.add(fileURLToPath(import.meta.resolve(specifier, pathToFileURL(path).href)));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === undefined) throw error;
      throw new Error(`${this.#label(path)} imports "${specifier}", which cannot be resolved (${code})`);
    }
    const target = posix.relative(posix.dirname(name), imported);
    return target.startsWith('.') ? target : `./${target}`;
  }

  #parse(code: string, path: string): SourceTextModule {
    try {
      return new SourceTextModule(code, { identifier: path });
    } catch (error) {
      throw new Error(`${this.#label(path)}: ${(error as Error).message}`);
    }
  }

  #replace(code: string, specifier: string, target: string): string {
    const pattern = new RegExp(`(\\bfrom\\s*|\\bimport\\s*)(["'])${RegExp.escape(specifier)}\\2`, 'g');
    return code.replace(pattern, (_match, keyword: string, quote: string) => `${keyword}${quote}${target}${quote}`);
  }

  #label(path: string): string {
    return relative(this.#root, path).split(sep).join('/');
  }
}
