/** Permanent dependency security policy. Release process emits pnpmfile.mjs. */
type Config = Record<string, unknown>;
const MINIMUM_AGE = 10080;
export function updateConfig(config: Config): Config {
  if (config.dangerouslyAllowAllBuilds === true) throw new Error("Unrestricted dependency builds are forbidden");
  if (config.ignorePnpmfile === true) throw new Error("Kernel policy cannot be disabled");
  return {
    ...config,
    minimumReleaseAge: Math.max(MINIMUM_AGE, typeof config.minimumReleaseAge === "number" ? config.minimumReleaseAge : 0),
    minimumReleaseAgeExclude: ["@gunesis-game/*"],
    minimumReleaseAgeStrict: true,
    trustPolicy: "no-downgrade",
    trustPolicyExclude: [],
    trustLockfile: false,
    blockExoticSubdeps: true,
    strictDepBuilds: true,
    dangerouslyAllowAllBuilds: false,
  };
}
export const hooks = { updateConfig };
