/** What was used on one day, in messages. The day is the one of Cloudflare, which is in UTC. */
export interface DayUse {
  readonly day: string;
  readonly used: number;
}
