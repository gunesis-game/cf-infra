import { fork } from 'node:child_process';
import type { StarterMessage } from './starter-message.ts';

/** Starts the launcher in the background, and waits until it works or says why not. */
export class Starter {
  readonly #file: string;

  /** Takes the file of the launcher. */
  constructor(file: string) {
    this.#file = file;
  }

  start(): Promise<StarterMessage> {
    return new Promise((resolve, reject) => {
      const child = fork(this.#file, ['--background'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: ['--disable-sigusr1', '--disable-warning=ExperimentalWarning'], windowsHide: true } as Parameters<typeof fork>[2]);
      child.on('error', reject);
      child.on('exit', (code) => reject(new Error(`the launcher stopped at once (${code})`)));
      child.on('message', (message) => {
        child.removeAllListeners('exit');
        child.disconnect();
        child.unref();
        resolve(message as StarterMessage);
      });
    });
  }
}
