// Trusted Node 26 synchronous load hook. Native resolution stays entirely with Node.
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && /\.m?ts$/.test(new URL(url).pathname) && new URL(url).pathname.split('/').includes('node_modules')) {
      // Read through Node's existing process permission boundary; do not grant extra access.
      return { format: 'module', source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'strip' }), shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
