import type { InstalledApp } from './installed-app.ts';
import type { LauncherState } from './launcher-state.ts';

/** The launcher's own page, which lists the apps. */
export class StartPage {
  show(state: LauncherState): string {
    const { email, drive, busy, outdated, apps, problems } = state;
    return this.#html(busy ? '<meta http-equiv="refresh" content="1">' : '', [
      ...(busy ? ['<p>Getting the apps…</p>'] : []),
      ...(apps.length > 0 ? [`<ul>${apps.map((app) => this.#app(app)).join('')}</ul>`] : busy || problems.length > 0 ? [] : ['<p>There are no apps yet.</p>']),
      ...problems.map((problem) => `<p class="problem">${this.#text(problem)}</p>`),
      ...(outdated && !busy ? ['<form method="post" action="/restart"><p>A new version of the launcher is ready. A restart stops the apps for a moment. <button>Restart</button></p></form>'] : []),
      `<footer><p>Signed in as ${this.#text(email)}</p>`,
      `<p>${drive ? 'Google Drive is connected. <a href="/drive">Connect it again</a>' : 'Google Drive is not connected. <a href="/drive">Connect Google Drive</a>'}</p>`,
      '<form method="post" action="/update"><button>Look for updates</button></form>',
      '<form method="post" action="/stop"><button>Stop</button></form></footer>',
    ].join('\n'));
  }

  /** Goes to the apps when the new launcher has had time to start. */
  restarting(): string {
    return this.#html('<meta http-equiv="refresh" content="3; url=/">', '<p>The launcher starts again…</p>\n<p><a href="/">All apps</a></p>');
  }

  /** A message, with a link if there is something to do. */
  message(text: string, link?: { href: string; label: string }): string {
    return this.#html('', `<p>${this.#text(text)}</p>${link ? `<p><a href="${this.#text(link.href)}">${this.#text(link.label)}</a></p>` : ''}`);
  }

  #app({ name, version }: InstalledApp): string {
    return `<li><a href="/open?app=${encodeURIComponent(name)}">${this.#text(name)}</a> <small>${this.#text(version)}</small></li>`;
  }

  #html(head: string, body: string): string {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
${head}
<title>Apps</title>
<style>
:root { color-scheme: light dark; }
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 36rem; margin: 4rem auto; padding: 0 1rem; }
ul { list-style: none; padding: 0; font-size: 1.25rem; }
.problem { border-left: 4px solid #c33; padding-left: 1rem; white-space: pre-wrap; }
p { overflow-wrap: anywhere; }
footer { margin-top: 3rem; opacity: .8; }
form { display: inline; }
</style>
</head>
<body>
<h1>Apps</h1>
${body}
</body>
</html>
`;
  }

  #text(text: string): string {
    return text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
  }
}
