import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Runs the pnpm of the workflow. It never gets the Cloudflare token, and never runs the scripts of a package. */
export class Pnpm {
  readonly #program: string;

  constructor(program = process.env.npm_execpath ?? 'pnpm') {
    this.#program = program;
  }

  async run(folder: string, ...options: string[]): Promise<void> {
    const { CF_INFRA_TOKEN: _token, ...env } = process.env;
    try {
      await promisify(execFile)(this.#program, [...options, '--ignore-scripts'], { cwd: folder, env });
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      throw new Error(`pnpm ${options[0]} failed: ${(stderr || stdout || String(error)).trim().slice(-2000)}`);
    }
  }
}
