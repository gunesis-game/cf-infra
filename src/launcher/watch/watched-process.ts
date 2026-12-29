import type { WindowsProcess } from './windows-process.ts';

/** What is known of a process that runs because of an app. */
export interface WatchedProcess {
  readonly process: WindowsProcess;
  /** Windows did not put it in the job, so ending the job does not end it. */
  readonly outside: boolean;
  /** Undefined until its path can be read, and `gone` if it ended before that. */
  kind?: 'app' | 'named' | 'system' | 'foreign' | 'gone';
}
