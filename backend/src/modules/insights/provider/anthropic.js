/**
 * The only code that talks to an AI provider. One request, one answer: no tools, no
 * conversation, no access to anything here.
 */
import Anthropic from '@anthropic-ai/sdk';
import { AiProviderError } from './errors.js';

const MAX_TOKENS = 4_000; // includes the model's thinking
const MAX_RETRIES = 1;

/**
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} options.model
 * @param {number} options.timeoutMs per attempt
 * @param {typeof fetch} [options.fetch] tests only
 */
export function createAnthropicProvider({ apiKey, model, timeoutMs, fetch }) {
  // Set here rather than left to the environment or a local profile: which account
  // pays, where data goes, and what is logged or traced. The SDK also reads
  // ANTHROPIC_CUSTOM_HEADERS; config/env.js refuses to start with it while AI is on.
  const client = new Anthropic({
    apiKey,
    authToken: null,
    webhookKey: null,
    baseURL: 'https://api.anthropic.com',
    logLevel: 'off', // its debug log would include the request
    openTelemetry: false, // its traces could carry the request
    timeout: timeoutMs,
    maxRetries: MAX_RETRIES,
    ...(fetch && { fetch }),
  });

  return {
    name: 'Anthropic',
    model,

    async generate({ system, input, schema }) {
      let response;
      try {
        response = await client.messages.create(
          {
            model,
            max_tokens: MAX_TOKENS,
            system,
            messages: [{ role: 'user', content: JSON.stringify(input) }],
            output_config: { effort: 'low', format: { type: 'json_schema', schema } },
          },
          // A ceiling over the attempts and the wait between them.
          { signal: AbortSignal.timeout(timeoutMs * (MAX_RETRIES + 1) + 10_000) },
        );
      } catch (err) {
        throw new AiProviderError('UNAVAILABLE', {
          status: err?.status ?? null,
          cause: err?.constructor?.name,
        });
      }

      // A refusal or a cut-off answer is not an answer.
      if (response.stop_reason !== 'end_turn') {
        throw new AiProviderError('INVALID', { cause: response.stop_reason });
      }
      let output;
      try {
        output = JSON.parse(
          response.content
            .filter((block) => block.type === 'text')
            .map((block) => block.text)
            .join(''),
        );
      } catch {
        throw new AiProviderError('INVALID', { cause: 'not_json' });
      }
      return {
        output,
        usage: {
          inputTokens: response.usage?.input_tokens,
          outputTokens: response.usage?.output_tokens,
        },
        model: response.model,
      };
    },
  };
}
