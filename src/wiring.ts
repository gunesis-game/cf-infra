import type { ListedData } from './launcher/listed-data.ts';

/** The part of what the contract package's `wiring` returns that is used here. */
export interface Wiring {
  readonly app: { file: string; takes: string[] };
  readonly stateful: ListedData[];
  readonly stateStore?: { file: string; takes: string[] };
}
