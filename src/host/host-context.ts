/** The part of the Workers execution context that the host uses. */
export interface HostContext {
  /** Undefined unless Cloudflare Access authenticated the request. */
  readonly access?: {
    getIdentity(): Promise<Record<string, unknown> | undefined>;
  };
}
