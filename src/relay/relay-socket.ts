/** The part of a WebSocket on Cloudflare that the relay uses. */
export interface RelaySocket {
  readonly readyState: number;
  send(message: string | Uint8Array<ArrayBuffer>): void;
  close(code?: number, reason?: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
