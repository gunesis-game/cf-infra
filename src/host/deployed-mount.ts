import type { Mount } from '@gunesis-game/pnpm-plugin-cf-infra/src/contract/mount.ts';

/** Where the app is deployed. Takes its values once, and throws an error on any attempt to change it. */
export class DeployedMount implements Mount {
  declare readonly pathUrl: URL;
  declare readonly state: Mount['state'];

  constructor(address: string, state: Mount['state']) {
    // Own properties, because deleting one that is only inherited would silently do nothing.
    Object.defineProperties(this, {
      // A new URL each time, because even a frozen one can be modified.
      pathUrl: { enumerable: true, get: () => new URL(address) },
      state: { enumerable: true, value: state },
    });
    Object.freeze(this);
  }
}
