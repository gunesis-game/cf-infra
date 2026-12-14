import type { HostQuestion } from '../relay/host-question.ts';
import type { StateAnswer } from './state-answer.ts';

/** Answers a request that the relay sent to this computer. The promise rejects if there is no answer. */
export type RelayAnswerer = (question: HostQuestion, body: Uint8Array) => Promise<StateAnswer>;
