import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import type { ManifestEntry } from '../../relay/manifest-entry.ts';
import type { MessageAnswer } from '../../relay/message-answer.ts';
import type { DriveRequests } from './drive-requests.ts';
import { FileFailure } from './file-failure.ts';
import { PartSize } from './part-size.ts';

/** Brings contents to Google Drive and back, in parts through the relay. */
export class DriveTransfer {
  readonly #requests: DriveRequests;

  constructor(requests: DriveRequests) {
    this.#requests = requests;
  }

  /** Brings the contents at `path` into the Drive of the user. Returns the receipt of the relay, with which a file can get them. */
  async upload(path: string, address: string, size: number): Promise<string> {
    const [file, part] = [await open(path, 'r'), new PartSize()];
    try {
      let line: object = { put: { address, size } };
      for (let offset = 0; ;) {
        const body = Buffer.allocUnsafe(Math.min(part.bytes, size - offset));
        if ((await file.read(body, 0, body.length, offset)).bytesRead !== body.length) throw new FileFailure('unavailable', 'the contents are not complete');
        const start = Date.now();
        const answer = await this.#requests.ask(line, body);
        part.took(Date.now() - start);
        if (answer.status !== 202) return JSON.parse(new TextDecoder().decode(answer.body)).receipt;
        offset += body.length;
        line = { put: { next: this.#next(answer) } };
      }
    } finally {
      await file.close();
    }
  }

  /** Creates the file at `path`. After an error, a part of it can be there. */
  async download(entry: ManifestEntry, path: string): Promise<void> {
    const { user, scope, files, path: name, address, size } = entry;
    const [file, part, hash] = [await open(path, 'wx', 0o600), new PartSize(), createHash('sha256')];
    try {
      let [line, total]: [object, number] = [{ shared: user === '', scope, files, path: name, address }, 0];
      for (;;) {
        const start = Date.now();
        const answer = await this.#requests.ask({ read: { ...line, length: part.bytes } });
        part.took(Date.now() - start);
        total += answer.body.length;
        hash.update(answer.body);
        await file.writeFile(answer.body);
        const next = this.#next(answer);
        if (next === undefined || total > size) break;
        line = { next };
      }
      if (total !== size || hash.digest('hex') !== address) throw new FileFailure('unavailable', 'Google Drive has other contents');
    } finally {
      await file.close();
    }
  }

  #next({ headers }: MessageAnswer): string | undefined {
    return headers.find(([header]) => header === 'x-next')?.[1];
  }
}
