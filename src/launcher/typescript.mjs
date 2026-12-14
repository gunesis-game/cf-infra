// Node.js runs TypeScript, but not below node_modules, where pnpm puts our packages.
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';

registerHooks({
  load(url, context, next) {
    if (!/^file:.*\/node_modules\/.*\.m?ts$/.test(url)) return next(url, context);
    return { format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8')), shortCircuit: true };
  },
});
