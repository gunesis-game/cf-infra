import type * as Ffi from 'node:ffi';
import type { WindowsFunctions } from './windows-functions.ts';
import type { WindowsProcess } from './windows-process.ts';

/**
 * A job object of Windows, which holds a process and what starts below it, and ends all of that when this process ends.
 * Windows leaves programs from the Microsoft Store out of it. A wrong call to Windows ends the process that makes it, so
 * this never belongs in the launcher itself.
 */
export class WindowsJob {
  readonly #windows: WindowsFunctions;
  readonly #job: bigint;
  readonly #port: bigint;
  readonly #message = Buffer.alloc(4);
  readonly #key = Buffer.alloc(8);
  readonly #id = Buffer.alloc(8);
  #list = Buffer.alloc(8 + 8 * 1024);

  constructor(ffi: typeof Ffi) {
    this.#windows = ffi.dlopen('kernel32.dll', {
      CreateJobObjectW: { return: 'pointer', arguments: ['pointer', 'pointer'] },
      CreateIoCompletionPort: { return: 'pointer', arguments: ['pointer', 'pointer', 'uint64', 'uint32'] },
      SetInformationJobObject: { return: 'int32', arguments: ['pointer', 'int32', 'pointer', 'uint32'] },
      QueryInformationJobObject: { return: 'int32', arguments: ['pointer', 'int32', 'pointer', 'uint32', 'pointer'] },
      AssignProcessToJobObject: { return: 'int32', arguments: ['pointer', 'pointer'] },
      TerminateJobObject: { return: 'int32', arguments: ['pointer', 'uint32'] },
      IsProcessInJob: { return: 'int32', arguments: ['pointer', 'pointer', 'pointer'] },
      GetQueuedCompletionStatus: { return: 'int32', arguments: ['pointer', 'pointer', 'pointer', 'pointer', 'uint32'] },
      OpenProcess: { return: 'pointer', arguments: ['uint32', 'int32', 'uint32'] },
      CloseHandle: { return: 'int32', arguments: ['pointer'] },
    }).functions as WindowsFunctions;
    this.#job = this.#succeeded('CreateJobObject', this.#windows.CreateJobObjectW(null, null));
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION with JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, so nothing outlives this process.
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(0x2000, 16);
    this.#succeeded('the limits of the job', this.#windows.SetInformationJobObject(this.#job, 9, limits, limits.length));
    // JOBOBJECT_ASSOCIATE_COMPLETION_PORT: a key, which nothing needs, and the port that gets the reports.
    this.#port = this.#succeeded('CreateIoCompletionPort', this.#windows.CreateIoCompletionPort(0xffffffffffffffffn, null, 0, 1));
    const port = Buffer.alloc(16);
    port.writeBigUInt64LE(this.#port, 8);
    this.#succeeded('the port of the job', this.#windows.SetInformationJobObject(this.#job, 7, port, port.length));
  }

  /** Puts a process that runs already in the job. */
  hold(processId: number): void {
    // PROCESS_SET_QUOTA and PROCESS_TERMINATE.
    const process = this.#succeeded('OpenProcess', this.#windows.OpenProcess(0x0101, 0, processId));
    try {
      this.#succeeded('AssignProcessToJobObject', this.#windows.AssignProcessToJobObject(this.#job, process));
    } finally {
      this.#windows.CloseHandle(process);
    }
  }

  /** Waits at most this many milliseconds for the next report. Returns the ID of a process that started, 0 for another report, and undefined for none. */
  next(milliseconds: number): number | undefined {
    if (this.#windows.GetQueuedCompletionStatus(this.#port, this.#message, this.#key, this.#id, milliseconds) === 0) return undefined;
    // JOB_OBJECT_MSG_NEW_PROCESS.
    return this.#message.readUInt32LE() === 6 ? Number(this.#id.readBigUInt64LE()) : 0;
  }

  /** The IDs of everything that runs in the job now. */
  running(): number[] {
    while (true) {
      // JOBOBJECT_BASIC_PROCESS_ID_LIST: how many there are, how many are in the list, and the list.
      const complete = this.#windows.QueryInformationJobObject(this.#job, 3, this.#list, this.#list.length, null) !== 0;
      const [all, listed] = [this.#list.readUInt32LE(0), this.#list.readUInt32LE(4)];
      if (complete && listed >= all) return Array.from({ length: listed }, (_, index) => Number(this.#list.readBigUInt64LE(8 + 8 * index)));
      if (all <= listed) throw new Error('Windows refused the list of the job');
      this.#list = Buffer.alloc(8 + 8 * all * 2);
    }
  }

  has(process: WindowsProcess): boolean {
    const inside = Buffer.alloc(4);
    return this.#windows.IsProcessInJob(process.handle, this.#job, inside) !== 0 && inside.readInt32LE() !== 0;
  }

  /** Changes whenever anything in the job does something, and starting a program always is. */
  activity(): string {
    // JOBOBJECT_BASIC_AND_IO_ACCOUNTING_INFORMATION: the page faults, and the operations that neither read nor write.
    const counts = Buffer.alloc(96);
    this.#succeeded('the counts of the job', this.#windows.QueryInformationJobObject(this.#job, 8, counts, counts.length, null));
    return `${counts.readUInt32LE(32)} ${counts.readBigUInt64LE(64)}`;
  }

  /** Ends everything in the job. */
  end(): void {
    this.#windows.TerminateJobObject(this.#job, 1);
  }

  #succeeded<Result extends number | bigint>(name: string, result: Result): Result {
    if (Number(result) === 0) throw new Error(`Windows refused ${name}`);
    return result;
  }
}
