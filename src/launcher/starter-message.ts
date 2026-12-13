/** What the launcher tells the bootstrap script, through the process that started it. */
export interface StarterMessage {
  readonly text: string;
  readonly failed: boolean;
}
