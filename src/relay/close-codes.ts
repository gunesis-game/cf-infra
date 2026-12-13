/** Why the relay closes a connection. */
export const closeCodes = {
  /** The connection is too old, so Access has to check the user again. */
  old: 4000,
  /** The host connected again, so this connection is not the host any more. */
  replaced: 4001,
  /** The computer could not prove that it is the host. */
  notHost: 4003,
  /** The relay was used as much as it may be on one day. */
  full: 4007,
  /** More messages than a connection may send. */
  tooMany: 4008,
  /** A message that no launcher sends. */
  wrong: 4009,
} as const;
