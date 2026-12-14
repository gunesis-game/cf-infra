import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { HomeFolder } from './home-folder.ts';
import type { Program } from './program.ts';

/**
 * Lets programs that are not browsers use an app as the user. Each key is for one program and one app, and lasts until
 * the user removes it. The file has only the hash of a key, so nobody can read the key there.
 */
export class ProgramKeys {
  readonly #home: HomeFolder;
  readonly #file = 'programs.json';
  #programs: (Program & { hash: string })[];

  constructor(home: HomeFolder) {
    this.#home = home;
    this.#programs = JSON.parse(home.read(this.#file) ?? '[]');
  }

  list(): Program[] {
    return this.#programs;
  }

  /** Returns a new key. The one that this program had for the app stops working. */
  add({ name, app }: Program): string {
    const key = randomBytes(32).toString('base64url');
    this.#save([...this.#without({ name, app }), { name, app, hash: this.#hash(key).toString('base64url') }]);
    return key;
  }

  remove(program: Program): void {
    this.#save(this.#without(program));
  }

  /** Takes the `Authorization` header of a request for the app. */
  accepts(app: string, authorization: string | undefined): boolean {
    const [, key] = /^Bearer +(\S+)$/i.exec(authorization ?? '') ?? [];
    if (key === undefined) return false;
    const hash = this.#hash(key);
    return this.#programs.some((program) => program.app === app && timingSafeEqual(Buffer.from(program.hash, 'base64url'), hash));
  }

  #without({ name, app }: Program): (Program & { hash: string })[] {
    return this.#programs.filter((program) => program.name !== name || program.app !== app);
  }

  #save(programs: (Program & { hash: string })[]): void {
    this.#home.write(this.#file, JSON.stringify(programs));
    this.#programs = programs;
  }

  #hash(key: string): Buffer {
    return createHash('sha256').update(key).digest();
  }
}
