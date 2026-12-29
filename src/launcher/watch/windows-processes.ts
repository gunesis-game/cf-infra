import type * as Ffi from 'node:ffi';
import type { WindowsFunctions } from './windows-functions.ts';
import { WindowsProcess } from './windows-process.ts';

/** Every process on the computer. */
export class WindowsProcesses {
  readonly #windows: WindowsFunctions;
  readonly #length = Buffer.alloc(4);
  #list = Buffer.alloc(1024 * 1024);

  constructor(ffi: typeof Ffi) {
    this.#windows = {
      ...ffi.dlopen('kernel32.dll', {
        OpenProcess: { return: 'pointer', arguments: ['uint32', 'int32', 'uint32'] },
        GetProcessTimes: { return: 'int32', arguments: ['pointer', 'pointer', 'pointer', 'pointer', 'pointer'] },
        WaitForSingleObject: { return: 'uint32', arguments: ['pointer', 'uint32'] },
        QueryFullProcessImageNameW: { return: 'int32', arguments: ['pointer', 'uint32', 'pointer', 'pointer'] },
        TerminateProcess: { return: 'int32', arguments: ['pointer', 'uint32'] },
        CloseHandle: { return: 'int32', arguments: ['pointer'] },
      }).functions,
      ...ffi.dlopen('ntdll.dll', {
        NtQuerySystemInformation: { return: 'int32', arguments: ['int32', 'pointer', 'uint32', 'pointer'] },
        NtQueryInformationProcess: { return: 'int32', arguments: ['pointer', 'int32', 'pointer', 'uint32', 'pointer'] },
      }).functions,
    } as WindowsFunctions;
  }

  /** Returns undefined if it is gone, or if this user may not end it. */
  open(id: number): WindowsProcess | undefined {
    // SYNCHRONIZE, PROCESS_QUERY_LIMITED_INFORMATION and PROCESS_TERMINATE.
    const handle = this.#windows.OpenProcess(0x101001, 0, id);
    return handle === 0n ? undefined : new WindowsProcess(this.#windows, id, handle);
  }

  /** The IDs of all processes that run, each with the one of its parent, which can have ended. */
  parents(): Map<number, number> {
    // SystemProcessInformation, and STATUS_INFO_LENGTH_MISMATCH while the list is too short.
    let status: number;
    while ((status = this.#windows.NtQuerySystemInformation(5, this.#list, this.#list.length, this.#length)) === 0xc0000004 - 2 ** 32) {
      this.#list = Buffer.alloc(this.#length.readUInt32LE() * 2);
    }
    if (status !== 0) throw new Error('Windows refused the list of processes');
    const parents = new Map<number, number>();
    for (let at = 0, next = -1; next !== 0; at += next) {
      next = this.#list.readUInt32LE(at);
      parents.set(Number(this.#list.readBigUInt64LE(at + 80)), Number(this.#list.readBigUInt64LE(at + 88)));
    }
    return parents;
  }
}
