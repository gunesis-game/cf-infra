/** The part of the storage of a Durable Object that the relay uses, only for its own count. */
export interface CountStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}
