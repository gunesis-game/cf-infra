/** Shows the steps for the visitor's system and starts the download. Without it, the page shows the steps for both. */
class DownloadPage {
  readonly #systems = ['windows', 'linux'];
  /** Remembered per tab, so that reloading the page does not download the script again. */
  readonly #downloaded = 'downloaded';

  start(): void {
    for (const command of document.querySelectorAll('.command')) this.#copying(command);
    const system = this.#system(navigator.userAgent);
    if (system === undefined) return;
    if (system === 'unsupported') {
      this.#show('#unsupported');
      return;
    }
    for (const other of this.#systems.filter((name) => name !== system)) this.#element(`#${other}`).hidden = true;
    this.#show('#other');
    this.#element('#other button').addEventListener('click', () => {
      for (const name of this.#systems) this.#show(`#${name}`);
      this.#element('#other').hidden = true;
    });
    this.#show(`#${system} .started`);
    if (sessionStorage.getItem(this.#downloaded) !== null) return;
    sessionStorage.setItem(this.#downloaded, system);
    this.#element(`#${system} a[download]`).click();
  }

  /** Undefined if it cannot be told. */
  #system(browser: string): string | undefined {
    if (/Windows NT/.test(browser)) return 'windows';
    if (/Android|iPhone|iPad|Macintosh|CrOS/.test(browser)) return 'unsupported';
    return /Linux/.test(browser) ? 'linux' : undefined;
  }

  #copying(command: Element): void {
    const button = command.querySelector('button')!;
    button.hidden = false;
    button.addEventListener('click', async () => {
      await navigator.clipboard.writeText(command.querySelector('code')!.textContent!);
      button.textContent = 'Copied';
      setTimeout(() => button.textContent = 'Copy', 2000);
    });
  }

  #show(selector: string): void {
    this.#element(selector).hidden = false;
  }

  #element(selector: string): HTMLElement {
    return document.querySelector<HTMLElement>(selector)!;
  }
}

new DownloadPage().start();
