import type { FolderPaths } from './folder-paths.ts';

/** A file that an app on this computer offers. */
export interface FileOffer {
  /** As the app gave it. It is resolved again for each copy, because a link in it can change. */
  readonly path: string;
  /** The folders of the app that offers it. */
  readonly folders: FolderPaths;
  /** Aborted when the offer ends. */
  readonly ended: AbortSignal;
}
