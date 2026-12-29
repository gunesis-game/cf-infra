import type { WindowsFunctions } from './windows-functions.ts';

/** A process that is held open. Until `close` is called, Windows gives its ID to no other one, also after it has ended. */
export class WindowsProcess {
  readonly id: number;
  /** For other calls to Windows. */
  readonly handle: bigint;
  /** When it started, in the unit of Windows. */
  readonly created: bigint;
  /** The ID that the process which started it had then. */
  readonly parent: number;
  readonly #windows: WindowsFunctions;

  constructor(windows: WindowsFunctions, id: number, handle: bigint) {
    this.#windows = windows;
    this.id = id;
    this.handle = handle;
    const times = [0, 1, 2, 3].map(() => Buffer.alloc(8));
    // PROCESS_BASIC_INFORMATION.
    const basic = Buffer.alloc(48);
    if (windows.GetProcessTimes(handle, ...times) === 0 || windows.NtQueryInformationProcess(handle, 0, basic, basic.length, null) !== 0) {
      this.close();
      throw new Error('Windows refused to tell about a process');
    }
    this.created = times[0].readBigUInt64LE();
    this.parent = Number(basic.readBigUInt64LE(40));
  }

  get ended(): boolean {
    return this.#windows.WaitForSingleObject(this.handle, 0) === 0;
  }

  /** The full path of its program, or undefined if Windows does not say, such as after it has ended. */
  get path(): string | undefined {
    const text = Buffer.alloc(65_536);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(text.length / 2);
    if (this.#windows.QueryFullProcessImageNameW(this.handle, 0, text, length) === 0) return undefined;
    return text.toString('utf16le', 0, length.readUInt32LE() * 2);
  }

  end(): void {
    this.#windows.TerminateProcess(this.handle, 1);
  }

  close(): void {
    this.#windows.CloseHandle(this.handle);
  }
}
