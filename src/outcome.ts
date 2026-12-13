/** What happened to one package, or to the page. */
export interface Outcome {
  readonly subject: string;
  readonly status: 'published' | 'up to date' | 'built' | 'compliant' | 'not an app' | 'not compliant' | 'failed' | 'central app' | 'removed';
  readonly details: string[];
}
