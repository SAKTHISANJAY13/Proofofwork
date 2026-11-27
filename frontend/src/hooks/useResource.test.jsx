import { describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useResource } from './useResource.js';

function deferredLoader() {
  const calls = [];
  const load = vi.fn(() => new Promise((resolve, reject) => calls.push({ resolve, reject })));
  return { load, calls };
}

describe('useResource', () => {
  it('ignores a slow earlier response after the request changes', async () => {
    const first = deferredLoader();
    const second = deferredLoader();
    const { result, rerender } = renderHook(({ load }) => useResource(load), {
      initialProps: { load: first.load },
    });
    rerender({ load: second.load });
    expect(result.current.loading).toBe(true);
    await act(async () => second.calls[0].resolve('new'));
    await act(async () => first.calls[0].resolve('old'));
    expect(result.current).toMatchObject({ data: 'new', loading: false });
  });

  it('keeps data while reloading, and keeps it if the reload fails', async () => {
    const { load, calls } = deferredLoader();
    const { result } = renderHook(() => useResource(load));
    await act(async () => calls[0].resolve('v1'));
    act(() => result.current.reload());
    expect(result.current).toMatchObject({ data: 'v1', loading: true });
    await act(async () => calls[1].reject(new Error('down')));
    expect(result.current).toMatchObject({ data: 'v1', loading: false });
    expect(result.current.error.message).toBe('down');
  });

  it('setData during a request discards that response and fetches again', async () => {
    const { load, calls } = deferredLoader();
    const { result } = renderHook(() => useResource(load));
    await act(async () => calls[0].resolve(['a']));
    act(() => result.current.reload());
    act(() => result.current.setData((list) => [...list, 'b']));
    expect(result.current.data).toEqual(['a', 'b']);
    await act(async () => calls[1].resolve(['a'])); // started before 'b' existed
    expect(result.current.data).toEqual(['a', 'b']);
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => calls[2].resolve(['a', 'b', 'c']));
    expect(result.current).toMatchObject({ data: ['a', 'b', 'c'], loading: false });
  });

  it('aborts the request on unmount', () => {
    let signal;
    const load = ({ signal: s }) => ((signal = s), new Promise(() => {}));
    const { unmount } = renderHook(() => useResource(load));
    unmount();
    expect(signal.aborted).toBe(true);
  });
});
