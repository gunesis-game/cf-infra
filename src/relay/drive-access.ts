/** What the relay keeps of Google Drive with a connection. Cloudflare keeps it with the connection, never in storage. */
export interface DriveAccess {
  /** The renewal token of Google and the user it is of, encrypted with the relay's key. The launcher has the same. */
  readonly sealed: string;
  /** Google's access token, while it works. */
  readonly token?: string;
  readonly until?: number;
}
