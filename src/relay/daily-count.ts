import type { CountStorage } from './count-storage.ts';

/**
 * Counts what the relay uses on one day, and says when that is enough. Cloudflare bills what goes over the included
 * amount instead of stopping. The unit is a message. A connection counts as 20, because Cloudflare charges a request
 * for it, and a request for 20 messages. The day is the one of Cloudflare, which is in UTC.
 */
export class DailyCount {
  readonly #storage: CountStorage;
  readonly #limit: number;
  readonly #key = 'used';
  /**
   * How much is saved ahead of its use, because every save is counted too. What was saved and not used is lost when
   * Cloudflare removes the relay from memory, so this starts small, and grows while the relay is busy.
   */
  readonly #ahead = { first: 4, most: 64 };
  #day = '';
  #used = 0;
  #saved = 0;
  #next = 0;

  constructor(storage: CountStorage, limit: number) {
    this.#storage = storage;
    this.#limit = limit;
  }

  /** Returns false if the day has no room for this. Also if the count cannot be read or saved, because then nobody knows. */
  take(amount: number): boolean {
    try {
      this.#load();
      if (this.#used + amount > this.#limit) return false;
      const used = this.#used + amount;
      if (used > this.#saved) {
        const saved = used + this.#next;
        this.#storage.put(this.#key, { day: this.#day, used: saved });
        this.#saved = saved;
        this.#next = Math.min(this.#next * 2, this.#ahead.most);
      }
      this.#used = used;
      return true;
    } catch (error) {
      console.error(`the count of the day does not work: ${error}`);
      return false;
    }
  }

  #load(): void {
    const day = new Date().toISOString().slice(0, 10);
    if (day === this.#day) return;
    const kept = this.#storage.get(this.#key) as { day: string; used: number } | undefined;
    this.#used = this.#saved = kept?.day === day ? kept.used : 0;
    this.#next = this.#ahead.first;
    this.#day = day;
  }
}
