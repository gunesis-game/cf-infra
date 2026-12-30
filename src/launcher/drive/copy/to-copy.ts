/** What the launcher sends to the process that copies one file from or to another launcher. */
export type ToCopy =
  /** Always the first. Without a `remote`, this side gets the file, and makes the offer of WebRTC. */
  | {
    readonly type: 'start';
    /** The folder of the project that has the WebRTC library. */
    readonly project: string;
    /** The address of a STUN server, or nothing to only use the addresses that this computer knows. */
    readonly stun: string;
    readonly path: string;
    /** The SHA-256 of the contents. */
    readonly address: string;
    /** For the side that gets the file. */
    readonly size?: number;
    /** What the other side sent, for the side that has the file. */
    readonly remote?: string;
  }
  /** What the other side answered. */
  | { readonly type: 'remote'; readonly sdp: string };
