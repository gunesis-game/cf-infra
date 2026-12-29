import type { ProgramPlace } from './program-place.ts';

/** What the launcher sends to the process that watches the programs of an app. */
export type ToWatch =
  /** Always the first. */
  | {
    readonly type: 'start';
    /** Of the process of the app. */
    readonly processId: number;
    /** What the author named. */
    readonly named: readonly ProgramPlace[];
    /** What Windows starts by itself. It may run too, and does not make the app busy. */
    readonly system: readonly ProgramPlace[];
  }
  /** The process of the app has ended, so nothing of it may be left. */
  | { readonly type: 'end' };
