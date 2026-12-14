import type { AppList } from './launcher/app-list.ts';
import type { ListedApp } from './launcher/listed-app.ts';
import type { PackedLauncher } from './packed-launcher.ts';
import type { ProjectBuilder } from './project-builder.ts';

/** Makes the static files of the page. */
export class SiteBuilder {
  readonly #projects: Pick<ProjectBuilder, 'first' | 'build'>;
  readonly #launcher: PackedLauncher;
  readonly #sources: Readonly<Record<string, string>>;

  /** Takes the files that do not depend on any app, by name. */
  constructor(projects: Pick<ProjectBuilder, 'first' | 'build'>, launcher: PackedLauncher, sources: Readonly<Record<string, string>>) {
    this.#projects = projects;
    this.#launcher = launcher;
    this.#sources = sources;
  }

  /** Returns the content of each file, by its path on the page. */
  async build(apps: ListedApp[]): Promise<Map<string, string | Buffer>> {
    const { project, files } = await this.#projects.build(apps);
    const list: AppList = { project, apps };
    return new Map([
      ['/apps.json', JSON.stringify(list)],
      ...Object.entries(this.#sources).map(([name, source]): [string, string] => [`/${name}`, this.#fill(source)]),
      ...files,
    ]);
  }

  /** The bootstrap scripts have the launcher in them, because nobody has signed in yet when they run. */
  #fill(source: string): string {
    return source.replaceAll('@@PROJECT@@', this.#projects.first()).replaceAll('@@LAUNCHER@@', this.#launcher.content.toString('base64'));
  }
}
