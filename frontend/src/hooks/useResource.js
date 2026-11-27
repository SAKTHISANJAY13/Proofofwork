import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * Load data from the API and keep it consistent under concurrency:
 * - a response is ignored if a newer request, a manual setData, or an unmount came
 *   after it (no stale overwrites);
 * - while reloading, the previous data stays visible and `loading` is true;
 * - setData() while a request is in flight triggers a fresh request, so the final
 *   state always reflects the newest server data.
 *
 * @param {(opts: { signal: AbortSignal }) => Promise<unknown>} load must be stable
 *        (a module function or useCallback), or it reloads on every render.
 */
export function useResource(load) {
  const [version, setVersion] = useState(0);
  const request = useMemo(() => ({ load, version }), [load, version]);
  const [result, setResult] = useState({ data: undefined, error: null, request: null });
  const generation = useRef(0);
  const latest = useRef(request);
  const inFlight = useRef(false);

  useEffect(() => {
    latest.current = request;
    inFlight.current = true;
    const controller = new AbortController();
    const startedAt = generation.current;
    const current = () => !controller.signal.aborted && startedAt === generation.current;
    request.load({ signal: controller.signal }).then(
      (data) => {
        if (!current()) return;
        inFlight.current = false;
        setResult({ data, error: null, request });
      },
      (error) => {
        if (!current()) return;
        inFlight.current = false;
        setResult((previous) => ({ data: previous.data, error, request }));
      },
    );
    return () => controller.abort();
  }, [request]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  /** Replace the data (a value, or a function of the previous data). */
  const setData = useCallback((next) => {
    generation.current += 1;
    const restart = inFlight.current;
    setResult((previous) => ({
      data: typeof next === 'function' ? next(previous.data) : next,
      error: null,
      request: latest.current,
    }));
    if (restart) setVersion((v) => v + 1);
  }, []);

  const loading = result.request !== request;
  return { data: result.data, error: loading ? null : result.error, loading, reload, setData };
}
