import type { ApprovedApp } from './approved-app.ts';

/** The page carries wiring and native bootstrap scripts. Package bytes stay in the registry. */
export class SiteBuilder {
  readonly #sources: Record<string, string>;

  constructor(sources: Readonly<Record<string, string>>, scripts: Readonly<Record<string, string>>) {
    this.#sources = { ...sources };
    for (const ext of ['ps1', 'sh']) {
      const script = scripts['native-bootstrap.' + ext];
      if (!script || /@@\w+@@/.test(script)) throw new Error('Missing or incomplete native bootstrap');
      this.#sources['bootstrap.' + ext] = script;
    }
  }

  build(apps: ApprovedApp[]): Map<string, string> {
    const files = new Map(Object.entries(this.#sources).map(([name, source]) => ['/' + name, source] as const));
    files.set('/apps.json', JSON.stringify({ apps: apps.map(app => app.listed) }));
    return files;
  }
}
