import { rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import type { HomeFolder } from './home-folder.ts';

/** Makes sure that one launcher runs per user, and lets a second start talk to the first. */
export class SingleInstance {
  readonly #address: string;
  #server: Server | undefined;

  constructor(home: HomeFolder) {
    this.#address = process.platform === 'win32' ? `\\\\.\\pipe\\cf-infra-${home.id()}` : home.in('launcher.sock');
  }

  /** Returns false if another launcher runs. Otherwise calls back with each command, and sends what that returns. */
  async claim(command: (name: string) => string): Promise<boolean> {
    if (await this.#listen(command)) return true;
    if (await this.send('') !== undefined) return false;
    // Left behind by a launcher that was stopped by force.
    if (process.platform !== 'win32') rmSync(this.#address, { force: true });
    return this.#listen(command);
  }

  /** Sends a command to the launcher that runs, and returns its answer. Undefined if there is none. */
  async send(name: string): Promise<string | undefined> {
    return new Promise((resolve) => {
      const socket = connect(this.#address);
      let answer = '';
      socket.setEncoding('utf8');
      socket.setTimeout(5000, () => socket.destroy());
      socket.on('connect', () => socket.write(`${name}\n`));
      socket.on('data', (text) => answer += text);
      socket.on('end', () => resolve(answer));
      socket.on('error', () => resolve(undefined));
      socket.on('close', () => resolve(undefined));
    });
  }

  release(): void {
    this.#server?.close();
  }

  #listen(command: (name: string) => string): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const server = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.on('error', () => {});
        socket.once('data', (text) => socket.end(command(String(text).trim())));
      });
      server.on('error', (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
      server.listen(this.#address, () => {
        this.#server = server;
        resolve(true);
      });
    });
  }
}
