/** A Worker that exists in the Cloudflare account. */
export interface DeployedWorker {
  readonly name: string;
  /** The immutable ID, which Access uses. */
  readonly id: string;
  readonly tags: string[];
}
