import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The launcher's folder on the user's computer. Files appear in it complete or not at all. */
export class HomeFolder {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
    mkdirSync(path, { recursive: true, mode: 0o700 });
  }

  in(...names: string[]): string {
    return join(this.path, ...names);
  }

  read(name: string): string | undefined {
    return existsSync(this.in(name)) ? readFileSync(this.in(name), 'utf8') : undefined;
  }

  /** Only this user of the computer can read the file. On Windows that comes from the folder it is in. */
  write(name: string, content: string | Buffer): void {
    this.add(name, (unfinished) => writeFileSync(unfinished, content, { mode: 0o600 }));
  }

  /** Lets `make` create a file or folder under a temporary name, and then gives it its real one. */
  add(name: string, make: (unfinished: string) => void): void {
    const unfinished = this.in(`${name}.${randomUUID()}.unfinished`);
    mkdirSync(dirname(unfinished), { recursive: true });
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

  /** Removes everything in a folder except the given names. Something that is in use stays until a later time. */
  keepOnly(folder: string, names: Iterable<string>): void {
    const kept = new Set(names);
    for (const name of existsSync(this.in(folder)) ? readdirSync(this.in(folder)) : []) {
      if (kept.has(name)) continue;
      try {
        this.remove(join(folder, name));
      } catch {
        // Windows does not remove a program that is running.
      }
    }
  }

  /** Different for every folder, for names that the whole computer shares. */
  id(): string {
    return createHash('sha256').update(this.path).digest('hex').slice(0, 32);
  }
}
