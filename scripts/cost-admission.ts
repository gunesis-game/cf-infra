import { isDeepStrictEqual } from 'node:util';

/**
 * Refuses every write to Cloudflare that can lead to usage, because no strict account-wide ceiling exists.
 * The only way through are the exceptions that the owner approved, see "Approved exceptions" in AGENTS.md.
 * Deliberately no environment, command line, analytics or spending-policy override.
 */
const exceptions: Record<string, object | undefined> = {
  'POST /workers/scripts/cf-infra/assets-upload-session': undefined,
  'POST /workers/assets/upload?base64=true': undefined,
  'PUT /workers/scripts/cf-infra': undefined,
  // With the exact content, because these could open another address.
  'POST /workers/scripts/cf-infra/subdomain': { enabled: false, previews_enabled: false },
  'PUT /workers/domains': { hostname: 'apps.gunesis.net', service: 'cf-infra', enabled: true, previews_enabled: false },
  'PUT /workers/scripts/cf-infra-relay': undefined,
  'POST /workers/scripts/cf-infra-relay/subdomain': { enabled: false, previews_enabled: false },
};

export function assertLiveAdmission(method: string, path: string, body?: object): void {
  const change = `${method} ${path}`;
  if (Object.hasOwn(exceptions, change) && (exceptions[change] === undefined || isDeepStrictEqual(body, exceptions[change]))) return;
  throw new Error(`Cost admission blocked: ${change} requires enforceable account-wide quota ceilings`);
}
