import { useCallback, useState } from 'react';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges.js';

/**
 * A page's one unsaved-changes guard, shared by all its note panels.
 *
 * @returns {(id: string) => { dirty: boolean, onDirty: (value: boolean) => void }}
 */
export function useDrafts() {
  const [dirty, setDirty] = useState(() => new Set());
  const [handlers] = useState(() => new Map());
  useUnsavedChanges(dirty.size ? 'Your unsaved note will be lost.' : null);

  const handler = useCallback(
    (id) => {
      if (!handlers.has(id)) {
        handlers.set(id, (value) =>
          setDirty((current) => {
            if (current.has(id) === value) return current;
            const next = new Set(current);
            if (value) next.add(id);
            else next.delete(id);
            return next;
          }),
        );
      }
      return handlers.get(id);
    },
    [handlers],
  );
  return (id) => ({ dirty: dirty.has(id), onDirty: handler(id) });
}
