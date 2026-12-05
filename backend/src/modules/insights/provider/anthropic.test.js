import { afterEach, describe, expect, it, vi } from 'vitest';
import { testEnv } from '../../../test/helpers.js';
import { OUTPUT_SCHEMA } from '../prompt.js';
import { createAnthropicProvider } from './anthropic.js';

const KEY = 'sk-test-not-a-real-key-000000';
const REQUEST = { system: 'SYSTEM', input: { skills: [] }, schema: OUTPUT_SCHEMA };

const reply = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'retry-after-ms': '1' },
  });
const message = (over = {}) =>
  reply(200, {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-haiku-5-5',
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '', signature: 'x' },
      { type: 'text', text: '{"summary":"ok"}' },
    ],
    usage: { input_tokens: 12, output_tokens: 3 },
    ...over,
  });

/** An adapter whose network is a function. No request leaves the machine. */
function adapter(respond, options = {}) {
  const fetch = vi.fn(respond);
  const provider = createAnthropicProvider({
    apiKey: KEY,
    model: 'claude-haiku-5-5',
    timeoutMs: 1_000,
    fetch,
    ...options,
  });
  return { provider, fetch };
}

afterEach(() => vi.unstubAllEnvs());

describe('Anthropic adapter', () => {
  it('asks once for structured output, with no tools', async () => {
    const { provider, fetch } = adapter(async () => message());
    expect(await provider.generate(REQUEST)).toEqual({
      output: { summary: 'ok' },
      usage: { inputTokens: 12, outputTokens: 3 },
      model: 'claude-haiku-5-5',
    });
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
    expect(JSON.parse(init.body)).toEqual({
      model: 'claude-haiku-5-5',
      max_tokens: 4000,
      system: 'SYSTEM',
      messages: [{ role: 'user', content: '{"skills":[]}' }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: OUTPUT_SCHEMA } },
    });
  });

  it('takes no address or credential from the environment', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://elsewhere.example');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'AMBIENT_TOKEN');
    const { provider, fetch } = adapter(async () => message());
    await provider.generate(REQUEST);
    const [url, init] = fetch.mock.calls[0];
    expect(new URL(url).host).toBe('api.anthropic.com');
    // This SDK version sends an API key as a bearer token.
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify([...headers])).not.toContain('AMBIENT_TOKEN');
  });

  it.each([429, 500, 529])('tries %i twice at most, then gives up quietly', async (status) => {
    const { provider, fetch } = adapter(async () =>
      reply(status, { type: 'error', error: { type: 'x', message: 'ECHOED_REQUEST' } }),
    );
    const error = await provider.generate(REQUEST).catch((e) => e);
    expect(error).toMatchObject({ kind: 'UNAVAILABLE', status });
    expect(JSON.stringify(error) + error.message).not.toContain('ECHOED_REQUEST');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not retry a refused key', async () => {
    const { provider, fetch } = adapter(async () =>
      reply(401, { type: 'error', error: { type: 'authentication_error', message: 'no' } }),
    );
    await expect(provider.generate(REQUEST)).rejects.toMatchObject({ status: 401 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('times out', async () => {
    const { provider, fetch } = adapter(
      (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
        ),
      { timeoutMs: 50 },
    );
    await expect(provider.generate(REQUEST)).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a refusal', { stop_reason: 'refusal', content: [] }],
    ['a cut-off answer', { stop_reason: 'max_tokens' }],
    ['text that is not JSON', { content: [{ type: 'text', text: 'Sure! {' }] }],
  ])('rejects %s', async (_name, over) => {
    const { provider } = adapter(async () => message(over));
    await expect(provider.generate(REQUEST)).rejects.toMatchObject({ kind: 'INVALID' });
  });
});

describe('AI settings', () => {
  it('are off by default and need a key when on', () => {
    expect(testEnv()).toMatchObject({
      AI_INSIGHTS_ENABLED: false,
      AI_MODEL: 'claude-haiku-5-5',
      AI_DAILY_CALL_LIMIT: 100,
    });
    expect(testEnv({ ANTHROPIC_API_KEY: '' }).ANTHROPIC_API_KEY).toBeUndefined();
    expect(() => testEnv({ AI_INSIGHTS_ENABLED: 'true' })).toThrow(/ANTHROPIC_API_KEY/);
    expect(testEnv({ AI_INSIGHTS_ENABLED: 'true', ANTHROPIC_API_KEY: KEY }).ANTHROPIC_API_KEY).toBe(
      KEY,
    );
  });

  it('refuse custom SDK headers when on, without repeating them', () => {
    const value = 'Authorization: Bearer not-a-real-secret';
    const on = { AI_INSIGHTS_ENABLED: 'true', ANTHROPIC_API_KEY: KEY };

    let error;
    try {
      testEnv({ ...on, ANTHROPIC_CUSTOM_HEADERS: value });
    } catch (err) {
      error = err;
    }
    expect(error?.message).toMatch(/must not be set[\s\S]*ANTHROPIC_CUSTOM_HEADERS/);
    expect(error.message).not.toContain('not-a-real-secret');

    // Off: no SDK client is made, so it starts as before and keeps no copy.
    const off = testEnv({ ANTHROPIC_CUSTOM_HEADERS: value });
    expect(off.ANTHROPIC_CUSTOM_HEADERS).toBe(true);
    expect(JSON.stringify(off)).not.toContain('not-a-real-secret');

    for (const empty of ['', '  \n']) {
      expect(testEnv({ ...on, ANTHROPIC_CUSTOM_HEADERS: empty }).ANTHROPIC_CUSTOM_HEADERS).toBe(
        false,
      );
    }
    expect(testEnv(on).ANTHROPIC_CUSTOM_HEADERS).toBe(false);
  });
});
