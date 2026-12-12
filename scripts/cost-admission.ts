/** A deployment transport is not an admission mechanism.
 * No authoritative pre-invocation account quota gate has been established.
 * Deliberately no environment, CLI, analytics or spending-policy override.
 */
export function assertLiveAdmission(operation:"worker-upload"|"domain-attachment"):never{
 throw Error("Cost admission blocked: "+operation+" requires enforceable account-wide quota ceilings");
}
