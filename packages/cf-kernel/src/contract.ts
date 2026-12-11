/** Platform-neutral contract v1. No Cloudflare bindings cross this boundary. */
export const CONTRACT_MAJOR = 1;
export const CAPABILITY_NAMES = Object.freeze(["logger", "kv"] as const);
export type CapabilityName = typeof CAPABILITY_NAMES[number];
export type Identity =
  | Readonly<{ kind: "user"; subject: string; email: string; groups: readonly string[]; expiresAt: number }>
  | Readonly<{ kind: "service"; clientId: string; expiresAt: number }>
  | Readonly<{ kind: "system"; trigger: "schedule" }>;

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
export interface KeyValueStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}
export type GrantedCapabilities = Readonly<Partial<{ logger: Logger; kv: KeyValueStore }>>;
export interface Context {
  readonly identity: Identity;
  readonly caps: GrantedCapabilities;
  defer(work: Promise<unknown>): void;
}
export type Schedule = "hourly" | "daily";
export interface ScheduleEvent {
  readonly scheduledTime: number;
}
export interface Plugin {
  readonly name: string;
  readonly contract: 1;
  readonly uses: readonly CapabilityName[];
  readonly schedule?: Schedule;
  onRequest?(request: Request, ctx: Context): Response | Promise<Response>;
  onSchedule?(event: ScheduleEvent, ctx: Context): void | Promise<void>;
}
export interface PluginGrant {
  readonly mount: string;
  readonly grants: readonly CapabilityName[];
}
export type GrantList = Readonly<{ plugins: Readonly<Record<string, PluginGrant>> }>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function fail(message: string): never { throw new TypeError(message); }

export function assertCapabilities(value: unknown): asserts value is CapabilityName[] {
  if (!Array.isArray(value) || Array.from(value).some(v => !CAPABILITY_NAMES.includes(v)) ||
      new Set(value).size !== value.length) fail("Expected unique known capability names");
}
export function assertPlugin(value: unknown, expectedName?: string): asserts value is Plugin {
  if (!record(value)) fail("Expected a plain plugin object");
  if (typeof value.name !== "string" || !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value.name) ||
      (expectedName !== undefined && value.name !== expectedName)) fail("Invalid plugin name");
  if (value.contract !== CONTRACT_MAJOR) fail("Unsupported contract major");
  assertCapabilities(value.uses);
  if (value.schedule !== undefined && value.schedule !== "hourly" && value.schedule !== "daily") fail("Invalid schedule");
  for (const hook of ["onRequest", "onSchedule"]) {
    if (value[hook] !== undefined && typeof value[hook] !== "function") fail("Invalid hook: " + hook);
  }
  if ((value.schedule !== undefined) !== (typeof value.onSchedule === "function")) fail("Schedule and onSchedule must be provided together");
}

export function assertGrantList(value: unknown): asserts value is GrantList {
  if (!record(value) || !record(value.plugins)) fail("Expected a plugin grant list");
  const mounts = new Set<string>();
  for (const [name, grant] of Object.entries(value.plugins)) {
    if (!record(grant) || typeof grant.mount !== "string" ||
        !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(grant.mount)) fail("Invalid mount for " + name);
    if (mounts.has(grant.mount)) fail("Duplicate mount: " + grant.mount);
    mounts.add(grant.mount);
    assertCapabilities(grant.grants);
  }
}

export function assertRegistration(plugins: readonly Plugin[], grants: GrantList): void {
  assertGrantList(grants);
  const seen = new Set<string>();
  for (const plugin of plugins) {
    assertPlugin(plugin);
    if (seen.has(plugin.name)) fail("Duplicate plugin: " + plugin.name);
    seen.add(plugin.name);
    if (!Object.hasOwn(grants.plugins, plugin.name)) fail("Missing grant: " + plugin.name);
    const grant = grants.plugins[plugin.name];
    if (plugin.uses.some(cap => !grant.grants.includes(cap))) fail("Undeclared grant: " + plugin.name);
  }
  for (const name of Object.keys(grants.plugins)) {
    if (!seen.has(name)) fail("Grant for uninstalled plugin: " + name);
  }
}
