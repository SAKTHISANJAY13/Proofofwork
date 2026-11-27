import { useCallback, useState } from 'react';

/**
 * Wraps an async action with submitting/error state, so every form handles loading
 * and failures the same way. run() never throws; it resolves to { ok, result | error }.
 */
export function useSubmit(action) {
  const [state, setState] = useState({ submitting: false, error: null });
  const run = useCallback(
    async (...args) => {
      setState({ submitting: true, error: null });
      try {
        const result = await action(...args);
        setState({ submitting: false, error: null });
        return { ok: true, result };
      } catch (error) {
        setState({ submitting: false, error });
        return { ok: false, error };
      }
    },
    [action],
  );
  const reset = useCallback(() => setState({ submitting: false, error: null }), []);
  return [run, state, reset];
}
