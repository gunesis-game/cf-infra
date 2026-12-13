import { spawn } from 'node:child_process';

/** Opens an address in the user's own browser. */
export class Browser {
  open(address: string): void {
    // Not through a shell, which could read characters of the address as a command.
    const [program, ...args] = process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler'] : ['xdg-open'];
    const child = spawn(program, [...args, address], { detached: true, stdio: 'ignore' });
    // The bootstrap script shows the address too, for a computer where this does not work.
    child.on('error', () => {});
    child.unref();
  }
}
