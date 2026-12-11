import type { Plugin, ScheduleEvent } from "./contract.ts";

/** Select due plugins from the scheduled UTC timestamp, not the wall clock. */
export function duePlugins(plugins: readonly Plugin[], event: ScheduleEvent): readonly Plugin[] {
  if (!Number.isFinite(event.scheduledTime)) throw new TypeError("Invalid schedule timestamp");
  const time = new Date(event.scheduledTime);
  if (!Number.isFinite(time.getTime())) throw new TypeError("Invalid schedule timestamp");
  const midnight = time.getUTCHours() === 0 && time.getUTCMinutes() === 0;
  return plugins.filter(plugin => plugin.schedule === "hourly" || (midnight && plugin.schedule === "daily"));
}
