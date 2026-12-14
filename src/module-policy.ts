import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isBuiltin, stripTypeScriptTypes } from 'node:module';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SourceTextModule } from 'node:vm';

/** Validate static imports without executing package code or emitting application modules. */
export class ModulePolicy {
  readonly #root: string;
  readonly #visited = new Set<string>();
  readonly #emit?: (path: string, source: string, imports: Map<string, string>) => void;
  #bytes = 0;

  constructor(root: string, emit?: (path: string, source: string, imports: Map<string, string>) => void) {
    this.#root = realpathSync(root);
    this.#emit = emit;
  }

  get count(): number { return this.#visited.size; }

  check(file: string): string {
    const path = realpathSync(file);
    const name = this.#label(path);
    if (name.startsWith('..') || name.includes(':')) throw new Error(`${path} is outside ${this.#root}`);
    if (this.#visited.has(path)) return name;
    this.#visited.add(path);
    const source = this.#read(path);
    this.#bytes += Buffer.byteLength(source);
    if (this.#bytes > 12.5 * 1024 * 1024) throw new Error('Module graph over the limit');
    this.#refuseDynamicImports(source, path);
    const imports = new Map<string, string>();
    for (const { specifier, attributes } of this.#parse(source, path).moduleRequests) {
      if (Object.keys(attributes).length > 0) throw new Error(`${name} imports "${specifier}" with attributes, which is not supported`);
      const target = this.#target(specifier, path);
      if (this.#emit) imports.set(specifier, target);
    }
    this.#emit?.(name, source, imports);
    return name;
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

  /** V8 only reports static imports, so a dynamic one would be delivered unchecked and with the wrong name. */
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

  #target(specifier: string, path: string): string {
    if (specifier.startsWith('cloudflare:')) throw new Error(`${this.#label(path)} imports "${specifier}"; an app must not contain Cloudflare code`);
    if (isBuiltin(specifier)) return specifier.startsWith('node:') ? specifier : `node:${specifier}`;
    let imported: string;
    try {
      imported = this.check(fileURLToPath(import.meta.resolve(specifier, pathToFileURL(path).href)));
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === undefined) throw error;
      throw new Error(`${this.#label(path)} imports "${specifier}", which cannot be resolved (${code})`);
    }
    return imported;
  }

  #parse(code: string, path: string): SourceTextModule {
    try {
      return new SourceTextModule(code, { identifier: path });
    } catch (error) {
      throw new Error(`${this.#label(path)}: ${(error as Error).message}`);
    }
  }

  #label(path: string): string {
    return relative(this.#root, path).split(sep).join('/');
  }
}
