import type { RelayNamespace } from './relay-namespace.ts';

/** What the Worker is told at delivery. */
export interface WorkerEnvironment {
  /** The address of the Zero Trust organisation, which signs the tokens. */
  readonly ISSUER: string;
  /** The tag of the Access application of the page. A token for another application is refused. */
  readonly AUDIENCE: string;
  /** The tag of the Access application of the channels. */
  readonly CHANNELS_AUDIENCE: string;
  /** Absent as long as the relay is not delivered. */
  readonly RELAY?: RelayNamespace;
}
