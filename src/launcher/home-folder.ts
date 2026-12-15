import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** A folder of the launcher on the user's computer, made when something is put in it. Files appear complete or not at all. */
export class HomeFolder {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  in(...names: string[]): string {
    return join(this.path, ...names);
  }

  read(name: string): string | undefined {
    return existsSync(this.in(name)) ? readFileSync(this.in(name), 'utf8') : undefined;
  }

  /** Only this user of the computer can read the file. On Windows that comes from the folder it is in. */
  write(name: string, content: string | Buffer): void {
    this.#add(name, (unfinished) => writeFileSync(unfinished, content, { mode: 0o600 }));
  }

  /** Lets `make` create a file or folder under a temporary name, and then gives it its real one. */
  #add(name: string, make: (unfinished: string) => void): void {
    const unfinished = this.in(`${name}.${randomUUID()}.unfinished`);
    mkdirSync(dirname(unfinished), { recursive: true, mode: 0o700 });
    try {
      make(unfinished);
      renameSync(unfinished, this.in(name));
    } finally {
      rmSync(unfinished, { recursive: true, force: true });
    }
  }

  remove(name: string): void {
    rmSync(this.in(name), { recursive: true, force: true });
  }

  /** Removes everything in a folder except the given names. Something that is in use stays until a later time. Returns whether it removed anything. */
  keepOnly(folder: string, names: Iterable<string>): boolean {
    const kept = new Set(names);
    let removed = false;
    for (const name of existsSync(this.in(folder)) ? readdirSync(this.in(folder)) : []) {
      if (kept.has(name)) continue;
      try {
        this.remove(join(folder, name));
        removed = true;
      } catch {
        // Windows does not remove a program that is running.
      }
    }
    return removed;
  }

  /** Different for every folder, for names that the whole computer shares. */
  id(): string {
    return createHash('sha256').update(this.path).digest('hex').slice(0, 32);
  }
}
