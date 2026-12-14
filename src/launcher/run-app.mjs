// The process of an app starts here.
import { pathToFileURL } from 'node:url';
import './typescript.mjs';

const { AppStarter } = await import('./app/app-starter.ts');
const send = process.send.bind(process);
process.on('disconnect', () => process.exit());
// A promise that the app forgot must not stop the requests of others.
process.on('unhandledRejection', (error) => console.error(error));
const { app } = await new Promise((resolve) => process.once('message', resolve));
// The contract guarantees that the Bootstrap class is the only export, whatever its name is.
const [App] = Object.values(await import(pathToFileURL(app.entry)));
const starter = new AppStarter(app, App, send);
process.on('message', (message) => starter.receive(message));
send({ type: 'ready' });
