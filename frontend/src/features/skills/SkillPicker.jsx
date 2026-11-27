import { useCallback, useId, useRef, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import ErrorState from '../../components/ErrorState.jsx';
import Select from '../../components/Select.jsx';
import { useDebouncedValue } from '../../hooks/useDebouncedValue.js';
import { useResource } from '../../hooks/useResource.js';
import { skillsApi } from './api.js';
import { KIND_LABELS, SEARCH_MAX_LENGTH } from './constants.js';

export const SEARCH_DEBOUNCE_MS = 250;

/**
 * Search and add skills: an accessible combobox (arrow keys, Enter, Escape) over a
 * list that also works with the mouse. Results are cached per search, so repeating
 * a search doesn't call the API again.
 */
export default function SkillPicker({
  claimedIds,
  pendingIds,
  limitReached,
  onClaim,
  refreshKey = 0,
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [kind, setKind] = useState('');
  const [activeId, setActiveId] = useState(null);
  const listId = useId();
  const cache = useRef(new Map());

  const debounced = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const key = JSON.stringify([debounced, category, kind, refreshKey]);

  const load = useCallback(
    async ({ signal }) => {
      const cached = cache.current.get(key);
      if (cached) return { key, skills: cached };
      const [q, cat, knd] = JSON.parse(key);
      const skills = await skillsApi.search({ q, category: cat, kind: knd }, { signal });
      cache.current.set(key, skills);
      return { key, skills };
    },
    [key],
  );
  const results = useResource(load);
  const categories = useResource(skillsApi.categories);

  // While the visible results don't match what's typed, they can't be selected.
  const stale = query.trim() !== debounced || results.loading || results.data?.key !== key;
  const skills = results.data?.skills ?? [];
  const selectable = (s) => !claimedIds.has(s.id) && !pendingIds.has(s.id) && !limitReached;
  const activeIndex = skills.findIndex((s) => s.id === activeId);
  const optionId = (s) => `${listId}-${s.id}`;

  function move(step) {
    if (!skills.length) return;
    const from = activeIndex === -1 && step < 0 ? 0 : activeIndex;
    const next = skills[(from + step + skills.length) % skills.length];
    setActiveId(next.id);
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' });
  }

  function onKeyDown(event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const skill = skills[activeIndex];
      if (!stale && skill && selectable(skill)) onClaim(skill);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setQuery('');
      setActiveId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_12rem]">
        <div className="space-y-1.5">
          <label htmlFor={`${listId}-search`} className="block text-sm font-medium">
            Search skills
          </label>
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted"
              aria-hidden="true"
            />
            <input
              id={`${listId}-search`}
              type="text"
              role="combobox"
              aria-expanded={skills.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeIndex >= 0 ? optionId(skills[activeIndex]) : undefined}
              autoComplete="off"
              maxLength={SEARCH_MAX_LENGTH}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveId(null);
              }}
              onKeyDown={onKeyDown}
              placeholder="e.g. dynamic programming"
              className="block w-full rounded-md border border-line bg-canvas py-2 pr-3 pl-9 text-sm placeholder:text-muted/60 focus:outline-2 focus:outline-accent"
            />
          </div>
        </div>
        <Select
          id={`${listId}-category`}
          label="Category"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          options={[
            { value: '', label: 'All categories' },
            ...(categories.data ?? []).map((c) => ({
              value: c.category,
              label: `${c.category} (${c.count})`,
            })),
          ]}
        />
        <Select
          id={`${listId}-kind`}
          label="Type"
          value={kind}
          onChange={(e) => setKind(e.target.value)}
          options={[
            { value: '', label: 'All types' },
            ...Object.entries(KIND_LABELS).map(([value, label]) => ({ value, label })),
          ]}
        />
      </div>

      {limitReached && (
        <p className="text-sm text-warning">
          You've reached the maximum number of claimed skills. Remove one to add another.
        </p>
      )}

      {results.error ? (
        <ErrorState title="Couldn't search skills" error={results.error} onRetry={results.reload} />
      ) : (
        <div className="rounded-md border border-line">
          <ul
            id={listId}
            role="listbox"
            aria-label="Skills"
            aria-busy={stale}
            className={`max-h-72 divide-y divide-line overflow-y-auto ${stale ? 'opacity-60' : ''}`}
          >
            {skills.map((skill) => {
              const claimed = claimedIds.has(skill.id);
              const pending = pendingIds.has(skill.id);
              const disabled = !selectable(skill) || stale;
              return (
                <li
                  key={skill.id}
                  id={optionId(skill)}
                  role="option"
                  aria-selected={skill.id === activeId}
                  aria-disabled={disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActiveId(skill.id)}
                  onClick={() => !disabled && onClaim(skill)}
                  className={`flex items-center justify-between gap-3 px-3 py-2.5 text-sm ${skill.id === activeId ? 'bg-elevated' : ''} ${disabled ? 'cursor-default' : 'cursor-pointer'}`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{skill.name}</span>
                    <span className="block text-xs text-muted">
                      {skill.category} · {KIND_LABELS[skill.kind]}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-medium">
                    {claimed ? (
                      <span className="inline-flex items-center gap-1 text-muted">
                        <Check className="size-3.5" aria-hidden="true" /> Claimed
                      </span>
                    ) : pending ? (
                      <span className="text-muted">Adding…</span>
                    ) : (
                      <span
                        className={`inline-flex items-center gap-1 ${limitReached ? 'text-muted' : 'text-accent'}`}
                      >
                        <Plus className="size-3.5" aria-hidden="true" /> Add
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
          <p
            role="status"
            className={`px-3 text-sm text-muted ${skills.length && !stale ? 'sr-only' : 'py-2.5'}`}
          >
            {stale
              ? 'Searching…'
              : skills.length
                ? `${skills.length} skills found`
                : 'No skills match your search.'}
          </p>
        </div>
      )}
    </div>
  );
}
