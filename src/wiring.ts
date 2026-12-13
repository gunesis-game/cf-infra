/** The part of what the contract package's `wiring` returns that is used here. */
export interface Wiring {
  readonly app: { file: string; takes: string[] };
  readonly stateful: { name: string }[];
  readonly stateStore?: { name: string };
}
