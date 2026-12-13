/** What happened to one package. */
export interface Outcome {
  readonly subject: string;
  readonly status: 'delivered' | 'up to date' | 'compliant' | 'not an app' | 'not compliant' | 'failed' | 'state store' | 'orphaned';
  readonly details: string[];
}
