import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { ApiError } from '../../services/http.js';
import { submissionsApi } from './api.js';
import { useSubmissionPolling } from './useSubmissionPolling.js';

let calls; // times, in ms since the start, at which the status was asked for
let answers;
let started;

beforeEach(() => {
  vi.useFakeTimers();
  started = Date.now();
  calls = [];
  answers = () => ({ state: 'QUEUED' });
  vi.spyOn(submissionsApi, 'status').mockImplementation(async (id, options) => {
    calls.push(Date.now() - started);
    return answers(calls.length, options);
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const fail = (status, code) => {
  throw new ApiError({ status, code, message: code });
};

function poll(props = {}) {
  const onStatus = vi.fn();
  const onGone = vi.fn();
  const view = renderHook((current) => useSubmissionPolling(current), {
    initialProps: { id: 's1', active: true, onStatus, onGone, ...props },
  });
  return { ...view, onStatus, onGone };
}

const wait = (ms) => act(() => vi.advanceTimersByTimeAsync(ms));

const hide = (hidden) =>
  act(async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
    document.dispatchEvent(new Event('visibilitychange'));
  });

describe('useSubmissionPolling', () => {
  it('waits 1 s, then longer each time, up to 5 s', async () => {
    const { onStatus } = poll();
    expect(calls).toEqual([]);
    await wait(20_000);
    expect(calls).toEqual([1000, 2500, 4750, 8125, 13_125, 18_125]);
    expect(onStatus).toHaveBeenCalledTimes(6);
  });

  it('doesn’t poll a submission that can’t change', async () => {
    poll({ active: false });
    await wait(60_000);
    expect(calls).toEqual([]);
  });

  it('stops at a final state', async () => {
    answers = (n) => ({ state: n < 3 ? 'PROCESSING' : 'INTERNAL_ERROR' });
    const { onStatus, result } = poll();
    await wait(60_000);
    expect(calls).toHaveLength(3);
    expect(onStatus).toHaveBeenLastCalledWith({ state: 'INTERNAL_ERROR' });
    expect(result.current.stopped).toBe(false);
  });

  it('gives up after two minutes, and starts again when asked', async () => {
    const { result } = poll();
    await wait(10 * 60_000);
    expect(result.current.stopped).toBe(true);
    const first = calls.length;
    expect(calls.at(-1)).toBeGreaterThanOrEqual(120_000);
    expect(calls.at(-1)).toBeLessThan(126_000);

    act(() => result.current.checkAgain());
    expect(result.current.stopped).toBe(false);
    const again = Date.now() - started;
    await wait(1000);
    expect(calls).toHaveLength(first + 1);
    expect(calls.at(-1)).toBe(again + 1000);
  });

  it('backs off while checks fail, reports it, and recovers', async () => {
    answers = (n) => (n <= 3 ? fail(0, 'NETWORK_ERROR') : { state: 'QUEUED' });
    const { result } = poll();
    await wait(1000);
    expect(result.current.problem?.code).toBe('NETWORK_ERROR');
    await wait(14_000); // 2 s, 4 s, 8 s after the first
    expect(calls).toEqual([1000, 3000, 7000, 15_000]);
    expect(result.current.problem).toBeNull();
    await wait(5000);
    expect(calls.at(-1)).toBe(20_000);
  });

  it('waits 30 s after a rate limit', async () => {
    answers = (n) => (n === 1 ? fail(429, 'RATE_LIMITED') : { state: 'QUEUED' });
    poll();
    await wait(30_999);
    expect(calls).toEqual([1000]);
    await wait(1);
    expect(calls).toEqual([1000, 31_000]);
  });

  it.each([
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ])('stops for good on %i', async (status, code) => {
    answers = () => fail(status, code);
    const { onGone, result } = poll();
    await wait(60_000);
    expect(calls).toHaveLength(1);
    expect(onGone).toHaveBeenCalledTimes(1);
    expect(result.current.problem).toBeNull();
  });

  it('pauses while the tab is hidden and resumes when it is shown', async () => {
    poll();
    await wait(1000);
    await hide(true);
    await wait(60_000);
    expect(calls).toHaveLength(1);
    await hide(false);
    await wait(1500);
    expect(calls).toHaveLength(2);
  });

  it('schedules nothing if a check ends, or the page opens, while hidden', async () => {
    let finish;
    answers = () => new Promise((resolve) => (finish = resolve));
    poll();
    await wait(1000);
    await hide(true);
    await act(async () => finish({ state: 'QUEUED' }));
    await wait(60_000);
    expect(calls).toHaveLength(1);

    poll({ id: 's2' }); // opened in a background tab
    await wait(60_000);
    expect(calls).toHaveLength(1);
  });

  it('never has two requests in flight', async () => {
    let finish;
    answers = () => new Promise((resolve) => (finish = resolve));
    poll();
    await wait(1000);
    await hide(true);
    await hide(false);
    await wait(30_000);
    expect(calls).toHaveLength(1);
    await act(async () => finish({ state: 'QUEUED' }));
    await wait(1500);
    expect(calls).toHaveLength(2);
  });

  it('stops and cancels the request when the page goes away', async () => {
    let signal;
    answers = (_n, options) => {
      signal = options.signal;
      return new Promise(() => {});
    };
    const { unmount } = poll();
    await wait(1000);
    unmount();
    expect(signal.aborted).toBe(true);
    await wait(60_000);
    expect(calls).toHaveLength(1);
  });
});
