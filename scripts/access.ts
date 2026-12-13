/** How people sign in. It says nothing about what they may do. Used by the setup of the account and by delivery. */
import { isDeepStrictEqual } from 'node:util';

export type Rule = { email: { email: string } } | { login_method: { id: string } };
export type Policy = { id: string; name: string; decision: string; include: Rule[]; require: Rule[]; exclude: Rule[]; reusable?: boolean };
export type Provider = { id: string; name: string; type: string };

/** Never says which address is wrong: the logs of this repository are public. */
export function emails(input: string): string[] {
  const list = [...new Set(input.split(',').map((email) => email.trim().toLowerCase()))].sort();
  if (list.some((email) => !/^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email))) {
    throw new Error('expected one or more complete email addresses, separated by commas');
  }
  return list;
}

export function googleProvider(providers: Provider[]): Provider {
  const matches = providers.filter(({ name, type }) => name === 'Google' && type === 'google');
  if (matches.length !== 1 || !matches[0].id) throw new Error('Existing Google provider missing or ambiguous');
  return matches[0];
}

export function policyBody(name: string, allowlist: string[], googleId: string): Omit<Policy, 'id'> {
  if (!googleId || allowlist.length === 0) throw new Error('a policy needs the Google provider and at least one email address');
  return {
    name,
    decision: 'allow',
    include: allowlist.map((email) => ({ email: { email } })),
    require: [{ login_method: { id: googleId } }],
    exclude: [],
  };
}

export function sameRules(a: unknown[], b: unknown[]): boolean {
  const sorted = (rules: unknown[]) => rules.map((rule) => JSON.stringify(rule)).sort();
  return isDeepStrictEqual(sorted(a), sorted(b));
}

/** Whether a policy only allows explicit email addresses that signed in with Google. */
export function isManagedPolicy(policy: Policy, googleId: string): boolean {
  return policy.reusable !== false && policy.decision === 'allow'
    && Array.isArray(policy.include) && policy.include.length > 0
    && policy.include.every((rule) => Object.keys(rule).length === 1 && 'email' in rule && typeof rule.email?.email === 'string')
    && Array.isArray(policy.require) && sameRules(policy.require, [{ login_method: { id: googleId } }])
    && Array.isArray(policy.exclude) && policy.exclude.length === 0;
}
