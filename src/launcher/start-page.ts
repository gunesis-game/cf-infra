import type { InstalledApp } from './installed-app.ts';
import type { LauncherState } from './launcher-state.ts';
import type { Program } from './program.ts';

/** The launcher's own page, which lists the apps. */
export class StartPage {
  show(state: LauncherState): string {
    const { email, busy, outdated, apps, problems, programs } = state;
    return this.#html(busy ? '<meta http-equiv="refresh" content="1">' : '', [
      ...(busy ? ['<p>Getting the apps…</p>'] : []),
      ...(apps.length > 0 ? [`<ul>${apps.map((app) => this.#app(app)).join('')}</ul>`] : busy || problems.length > 0 ? [] : ['<p>There are no apps yet.</p>']),
      ...problems.map((problem) => `<p class="problem">${this.#text(problem)}</p>`),
      ...(outdated && !busy ? ['<form method="post" action="/restart"><p>A new version of the launcher is ready. A restart stops the apps for a moment. <button>Restart</button></p></form>'] : []),
      // Not while the page loads itself again, because that empties the form.
      ...(busy ? [] : [this.#programs(programs, apps)]),
      `<footer><p>Signed in as ${this.#text(email)}</p>`,
      '<form method="post" action="/update"><button>Look for updates</button></form>',
      '<form method="post" action="/stop"><button>Stop</button></form></footer>',
    ].join('\n'));
  }

  /** Shows a key, which is the only time that anyone can see it. */
  key({ name, app }: Program, address: string, key: string): string {
    return this.#html('', `<p>${this.#text(name)} can use ${this.#text(app)} now, as you. Give it this address and this header:</p>
<pre>${this.#text(address)}</pre>
<pre>Authorization: Bearer ${this.#text(key)}</pre>
<p>Keep the header secret. It is not shown again, but you can make a new one.</p>
<p><a href="/">All apps</a></p>`);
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

  #programs(programs: Program[], apps: InstalledApp[]): string {
    const field = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${this.#text(value)}">`;
    const listed = programs.map(({ name, app }) => `<li>${this.#text(name)} can use ${this.#text(app)} <form method="post" action="/programs/remove">${field('name', name)}${field('app', app)}<button>Remove</button></form></li>`);
    const options = apps.map(({ name }) => `<option>${this.#text(name)}</option>`);
    return [
      ...(listed.length + options.length > 0 ? ['<h2>Programs</h2>'] : []),
      ...(listed.length > 0 ? [`<ul>${listed.join('')}</ul>`] : []),
      ...(options.length > 0 ? [
        '<p>Other programs on this computer, such as scripts, need a key to use an app as you.</p>',
        `<form method="post" action="/programs"><input name="name" required maxlength="60" placeholder="Name of the program" aria-label="Name of the program"> <select name="app" aria-label="App">${options.join('')}</select> <button>Make a key</button></form>`,
      ] : []),
    ].join('\n');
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
h2 { margin-top: 3rem; }
h2 ~ ul { font-size: 1rem; }
p, pre { overflow-wrap: anywhere; }
pre { white-space: pre-wrap; }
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
