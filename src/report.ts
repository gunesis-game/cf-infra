import type { Outcome } from './outcome.ts';

/** Presents the outcomes in the job's log and summary. */
export class Report {
  readonly #outcomes: Outcome[];

  constructor(outcomes: Outcome[]) {
    this.#outcomes = outcomes;
  }

  failed(): boolean {
    return this.#outcomes.some(({ status }) => status === 'failed' || status === 'not compliant');
  }

  text(): string {
    if (this.#outcomes.length === 0) return 'The registry has no packages that this token can read.';
    return this.#outcomes
      .map(({ subject, status, details }) => [`${status}: ${subject}`, ...details.map((detail) => this.#indent(detail))].join('\n'))
      .map((text) => this.#withoutCommands(text))
      .join('\n');
  }

  markdown(): string {
    return `## Delivery\n\n\`\`\`\`text\n${this.text().replaceAll('````', "''''")}\n\`\`\`\`\n`;
  }

  #indent(text: string): string {
    return text.split('\n').map((line) => `  ${line}`).join('\n');
  }

  /** Text from a package must not be able to give GitHub Actions a workflow command. */
  #withoutCommands(text: string): string {
    return text.replaceAll('::', ': :').replaceAll('##[', '## [');
  }
}
