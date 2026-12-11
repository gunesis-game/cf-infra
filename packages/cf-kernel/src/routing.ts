import { assertRegistration } from "./contract.ts";
import type { Plugin, GrantList } from "./contract.ts";

export interface MountedPlugin {
  readonly plugin: Plugin;
  readonly mount: string;
}

export function createRouter(plugins: readonly Plugin[], grants: GrantList) {
  assertRegistration(plugins, grants);
  const routes: readonly MountedPlugin[] = Object.freeze(plugins.map(plugin =>
    Object.freeze({ plugin, mount: grants.plugins[plugin.name].mount })
  ).sort((a, b) => b.mount.length - a.mount.length));
  return Object.freeze({
    match(pathname: string): MountedPlugin | undefined {
      if (!pathname.startsWith("/")) return undefined;
      return routes.find(({mount}) => mount === "/" || pathname === mount || pathname.startsWith(mount + "/"));
    }
  });
}
