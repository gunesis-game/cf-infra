// The process that copies one file from or to another computer starts here. It never has a token.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import '../typescript.mjs';

const { FileReceiver } = await import('./file-receiver.ts');
const { FileSender } = await import('./file-sender.ts');
const { PeerLink } = await import('./peer-link.ts');
const { ShareFailure } = await import('../share-failure.ts');
process.on('disconnect', () => process.exit());
const tell = (message) => new Promise((resolve) => process.send(message, resolve));
const { project, stun, path, maxBytes, remote } = await new Promise((resolve) => process.once('message', resolve));
let link;
let moment = 5000;
try {
  const { PeerConnection } = createRequire(join(project, 'package.json'))('node-datachannel');
  link = new PeerLink(new PeerConnection('cf-infra', { iceServers: stun ? [stun] : [] }));
  process.on('message', (message) => {
    if (message.type === 'remote') link.answered(message.sdp);
    else link.fail(new ShareFailure('gone', 'the offer ended during the copy'));
  });
  await tell({ type: 'description', sdp: await link.describe(remote) });
  if (remote === undefined) {
    await new FileReceiver(link).receive(path, maxBytes);
  } else {
    await new FileSender(link).send(path);
    moment = 0;
  }
  await tell({ type: 'done' });
} catch (error) {
  await tell({ type: 'failed', message: error.message, reason: error.reason, code: error.code });
}
// The side that gets the file ends first, and the other one waits for that.
await link?.close(remote === undefined ? 200 : moment);
process.exit();
