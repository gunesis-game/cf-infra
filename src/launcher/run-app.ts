/** Entry point of an isolated app process in the native launcher package. */
import { pathToFileURL } from 'node:url';
import { AppStarter } from './app/app-starter.ts';
import type { InstalledApp } from './installed-app.ts';
import type { ToApp } from './app/to-app.ts';
const send = process.send!.bind(process);
process.on('disconnect', () => process.exit());
process.on('unhandledRejection', error => console.error(error));
const { app } = await new Promise<{ app: InstalledApp }>(resolve => process.once('message', resolve));
const [App] = Object.values(await import(pathToFileURL(app.entry).href));
const starter = new AppStarter(app, App, send);
process.on('message', message => starter.receive(message as ToApp));
send({ type: 'ready' });
