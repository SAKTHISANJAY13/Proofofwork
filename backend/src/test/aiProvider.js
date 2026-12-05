/** A stand-in for the AI provider. Tests never call a real one. */
import { AiProviderError } from '../modules/insights/provider/errors.js';

/** A valid answer that uses whatever was sent. */
export const goodAnswer = ({ candidates, skills }) => ({
  summary: 'FAKE_SUMMARY: you have results worth building on.',
  skillNotes: skills.slice(0, 1).map((s) => ({ skill: s.skill, note: 'FAKE_NOTE' })),
  recommendations: candidates.slice(0, 2).map((c) => ({ ref: c.ref, reason: 'FAKE_REASON' })),
});

/**
 * Records every request. Set `answer` to a function of the input, `failure` to a
 * provider error kind, and `hold` to a promise to keep a call open.
 */
export function createFakeAiProvider() {
  return {
    name: 'Anthropic',
    model: 'fake-model',
    calls: [],
    answer: goodAnswer,
    failure: null,
    hold: null,
    waiting: [],
    /** Resolves when the next call arrives, however long the app takes to make it. */
    nextCall() {
      return new Promise((resolve) => this.waiting.push(resolve));
    },
    async generate(request) {
      this.calls.push(request);
      this.waiting.splice(0).forEach((resolve) => resolve());
      await this.hold;
      if (this.failure) throw new AiProviderError(this.failure, { status: 529 });
      return {
        output: this.answer(request.input),
        usage: { inputTokens: 100, outputTokens: 50 },
        model: this.model,
      };
    },
  };
}
