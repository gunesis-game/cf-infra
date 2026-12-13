import { rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import type { Server } from 'node:net';
import type { HomeFolder } from './home-folder.ts';

/**
 * Brings commands from a start of the launcher to the one that runs: the one that has the port. Not through that port,
 * because websites and other users of the computer can reach it too.
 */
export class LauncherCommands {
  readonly #address: string;
  #server: Server | undefined;

  constructor(home: HomeFolder) {
    this.#address = process.platform === 'win32' ? `\\\\.\\pipe\\cf-infra-${home.id()}` : home.in('launcher.sock');
  }

  /** Calls back with each command, and sends what that returns. Only for the launcher that has the port. */
  async receive(command: (name: string) => string): Promise<void> {
    // Nobody else has the port, so this is from a launcher that was stopped by force.
    if (process.platform !== 'win32') rmSync(this.#address, { force: true });
    return new Promise((resolve, reject) => {
      this.#server = createServer((socket) => {
        socket.setEncoding('utf8');
        socket.on('error', () => {});
        socket.once('data', (text) => socket.end(command(String(text).trim())));
      });
      this.#server.on('error', reject);
      this.#server.listen(this.#address, resolve);
    });
  }

  /** Returns the answer of the launcher that runs. Undefined if there is none. */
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

  close(): void {
    this.#server?.close();
  }
}
