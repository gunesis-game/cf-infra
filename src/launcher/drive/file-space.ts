import type { ManifestKey } from '../../relay/manifest-key.ts';

/** Whose files they are: those of one user in an interface of an app, or those of everyone on a channel. */
export type FileSpace = Omit<ManifestKey, 'path'>;
