// The process that watches the programs of one app starts here. When it ends, Windows ends the app and its programs.
import * as ffi from 'node:ffi';
import '../typescript.mjs';

const { JobWatcher } = await import('./job-watcher.ts');
const { ProgramList } = await import('./program-list.ts');
const { WindowsJob } = await import('./windows-job.ts');
const { WindowsProcesses } = await import('./windows-processes.ts');
process.on('disconnect', () => process.exit());
const { processId, named, system } = await new Promise((resolve) => process.once('message', resolve));
const watcher = new JobWatcher(new WindowsJob(ffi), new WindowsProcesses(ffi), processId, new ProgramList(named, true), new ProgramList(system, true), (message) => process.send(message));
process.on('message', () => watcher.end());
await watcher.run();
// After the last message.
process.disconnect();
