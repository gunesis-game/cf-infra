import type { MessageAnswer } from '../../relay/message-answer.ts';
import type { RelayConnection } from '../relay-connection.ts';
import { FileFailure } from './file-failure.ts';

/** Asks the relay, on the channel that it answers itself. No app sends to it. */
export class DriveRequests {
  readonly channel = 'drive';
  readonly #relay: RelayConnection;

  constructor(relay: RelayConnection) {
    this.#relay = relay;
  }

  /** Throws the contract's reason if the relay did not do it, or cannot be reached. */
  async ask(line: object, body?: Uint8Array): Promise<MessageAnswer> {
    let answer: MessageAnswer | undefined;
    try {
      answer = await this.#relay.send(this.channel, 'cf-infra', this.#state(line, body));
    } catch (error) {
      throw new FileFailure('unavailable', (error as Error).message);
    }
    if (answer !== undefined && answer.status < 300) return answer;
    const text = answer === undefined ? 'the relay gave no answer' : `the relay answered ${answer.status}: ${new TextDecoder().decode(answer.body).slice(0, 300)}`;
    const reasons = { 401: 'not-allowed', 403: 'not-allowed', 409: 'changed', 507: 'full' } as const;
    throw new FileFailure(reasons[answer?.status as keyof typeof reasons] ?? 'unavailable', text);
  }

  async json(line: object): Promise<any> {
    return JSON.parse(new TextDecoder().decode((await this.ask(line)).body));
  }

  /** For what another launcher answers. Returns undefined if nobody does within that many milliseconds. */
  async others(line: object, limit: number): Promise<any> {
    try {
      const answer = await this.#relay.send(this.channel, 'cf-infra', this.#state(line), { limit, quiet: true });
      return answer?.status === 200 ? JSON.parse(new TextDecoder().decode(answer.body)) : undefined;
    } catch {
      return undefined;
    }
  }

  #state(line: object, body: Uint8Array = new Uint8Array()): Uint8Array {
    return Buffer.concat([Buffer.from(`${JSON.stringify(line)}\n`), body]);
  }
}
