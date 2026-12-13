import type { StateField } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/state-field.ts';

/** Data that an app keeps, as its author described it. */
export interface ListedData {
  /** The name of the interface that extends `Stateful`. */
  readonly name: string;
  readonly fields: readonly StateField[];
}
