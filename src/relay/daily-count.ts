import type { DayUse } from './day-use.ts';
import type { RelayMember } from './relay-member.ts';
import type { RelaySocket } from './relay-socket.ts';
import type { RelayState } from './relay-state.ts';

/**
 * Counts what the relay uses on one day, and says when that is enough. Cloudflare bills what goes over the included
 * amount instead of stopping. The unit is a message. A connection counts as 20, because Cloudflare charges a request
 * for it, and a request for 20 messages.
 * The count is spread over the open connections, and a closed one leaves its part to another. Only when none is open,
 * it is in the storage, so messages cause no calls to that.
 */
export class DailyCount {
  readonly #state: RelayState;
  readonly #limit: number;
  readonly #key = 'used';

  constructor(state: RelayState, limit: number) {
    this.#state = state;
    this.#limit = limit;
  }

  /**
   * Returns what a new connection starts with, or undefined if the day has no room for it. Also if the storage does
   * not work, because then nobody knows. `share` is the part of the day that this connection may use up.
   */
  open(amount: number, share = 1): DayUse | undefined {
    try {
      const alone = this.#open().length === 0;
      const before = alone ? this.#kept() : this.#total();
      if (before + amount > this.#limit * share) return undefined;
      // This stays in the storage, so a relay that restarts without closing its connections loses only what came later.
      if (alone) this.#keep(before + amount);
      return { day: this.#today(), used: alone ? before + amount : amount };
    } catch (error) {
      this.#failed(error);
      return undefined;
    }
  }

  /** Counts a message from this connection. Returns false if the day has no room for it. */
  take(socket: RelaySocket): boolean {
    try {
      const open = this.#open();
      // A connection that was closed can still have messages on the way.
      const holder = open.includes(socket) ? socket : open[0];
      const total = holder === undefined ? this.#kept() : this.#total();
      if (total + 1 > this.#limit) return false;
      if (holder === undefined) this.#keep(total + 1);
      else this.#set(holder, this.#used(holder) + 1);
      return true;
    } catch (error) {
      this.#failed(error);
      return false;
    }
  }

  /** Has to be called before the relay closes a connection, and when one was closed. The second time does nothing. */
  release(socket: RelaySocket): void {
    try {
      const used = this.#used(socket);
      if (used === 0) return;
      const other = this.#open().find((one) => one !== socket);
      if (other === undefined) this.#keep(used);
      else this.#set(other, this.#used(other) + used);
      this.#set(socket, 0);
    } catch (error) {
      this.#failed(error);
    }
  }

  #open(): RelaySocket[] {
    return this.#state.getWebSockets().filter(({ readyState }) => readyState === 1);
  }

  #total(): number {
    return this.#open().reduce((sum, socket) => sum + this.#used(socket), 0);
  }

  #used(socket: RelaySocket): number {
    return this.#ofToday((socket.deserializeAttachment() as RelayMember).use);
  }

  #set(socket: RelaySocket, used: number): void {
    socket.serializeAttachment({ ...socket.deserializeAttachment() as RelayMember, use: { day: this.#today(), used } });
  }

  #kept(): number {
    return this.#ofToday(this.#state.storage.kv.get(this.#key) as DayUse | undefined);
  }

  #keep(used: number): void {
    this.#state.storage.kv.put(this.#key, { day: this.#today(), used });
  }

  #ofToday(use: DayUse | undefined): number {
    return use?.day === this.#today() ? use.used : 0;
  }

  #today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  #failed(error: unknown): void {
    console.error(`the count of the day does not work: ${error}`);
  }
}
