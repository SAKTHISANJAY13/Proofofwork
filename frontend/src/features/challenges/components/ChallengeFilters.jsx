import { useState } from 'react';
import { Search } from 'lucide-react';
import Button from '../../../components/Button.jsx';
import Select from '../../../components/Select.jsx';
import TextField from '../../../components/TextField.jsx';
import { DIFFICULTY_LABELS } from '../../../components/difficulty.js';
import TopicPicker from '../../skills/TopicPicker.jsx';
import { SEARCH_MAX, TOPICS_MAX } from '../constants.js';

const DIFFICULTY_OPTIONS = [
  { value: '', label: 'Any difficulty' },
  ...Object.entries(DIFFICULTY_LABELS).map(([value, label]) => ({ value, label })),
];

/** The title search. Applied when submitted, so typing doesn't send requests. */
function TitleSearch({ initial, onSearch }) {
  const [text, setText] = useState(initial);
  return (
    <form
      role="search"
      className="flex flex-1 basis-60 items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <div className="min-w-0 flex-1">
        <TextField
          id="challenge-search"
          label="Search by title"
          type="search"
          maxLength={SEARCH_MAX}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <Button type="submit" variant="secondary">
        <Search className="size-4" aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">Search</span>
      </Button>
    </form>
  );
}

/**
 * Search, difficulty and topic filters. `children` adds controls beside difficulty.
 *
 * @param {object} props
 * @param {{ q: string, difficulty: string, skills: string[] }} props.filters
 * @param {(changes: object) => void} props.onChange
 */
export default function ChallengeFilters({ filters, onChange, children }) {
  const chosen = filters.skills.length;
  // Open at first when topics are already chosen; afterwards only the reader closes it.
  const [open, setOpen] = useState(chosen > 0);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {/* Keyed so that going back in history refills the box. */}
        <TitleSearch key={filters.q} initial={filters.q} onSearch={(q) => onChange({ q })} />
        <Select
          id="challenge-difficulty"
          label="Difficulty"
          className="basis-40"
          options={DIFFICULTY_OPTIONS}
          value={filters.difficulty}
          onChange={(event) => onChange({ difficulty: event.target.value })}
        />
        {children}
      </div>
      <details
        className="rounded-md border border-line bg-surface"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="cursor-pointer px-3 py-2 text-sm pointer-coarse:min-h-11">
          Topics{chosen > 0 && <span className="text-muted"> · {chosen} selected</span>}
        </summary>
        <div className="space-y-2 border-t border-line p-3">
          {chosen > 1 && (
            <p className="text-xs text-muted">Showing challenges that have all of these topics.</p>
          )}
          <TopicPicker
            id="filter-topics"
            keyBy="slug"
            max={TOPICS_MAX}
            value={filters.skills}
            onChange={(skills) => onChange({ skills })}
          />
        </div>
      </details>
    </div>
  );
}
