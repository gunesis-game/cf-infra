import type { Channel } from '../relay/channel.ts';
import type { NamedProgram } from './named-program.ts';

/** What the launcher needs to create the Bootstrap class of an app, from what the contract package's `wiring` reports. */
export interface AppWiring {
  /** What its constructor takes, in that order: "Mount", or the names of the interfaces below. */
  readonly takes: readonly string[];
  /** The channel that the app gets messages from, if it is on one. */
  readonly channel?: Channel;
  /** What the app sends with, each with the name of the channel that it sends to. */
  readonly producers: readonly { readonly name: string; readonly channel: string }[];
  /** The name of the interface that gives the app what was sent, if it has one. */
  readonly consumer?: string;
  /** The names of the folders that the app asks for. */
  readonly folders: readonly string[];
  /** The names of the interfaces with files of the user that the app asks for. */
  readonly userFiles: readonly string[];
  /** The names of the interfaces with files that belong to everyone on `channel`, which is there if there are any. */
  readonly sharedUserFiles: readonly string[];
  /** The name of the interface with which the app asks to start other programs, and what its author named. Not there if it does not ask. */
  readonly childProcesses?: { readonly name: string; readonly programs: readonly NamedProgram[] };
}
