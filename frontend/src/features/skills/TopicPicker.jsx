import Button from '../../components/Button.jsx';
import { useResource } from '../../hooks/useResource.js';
import { errorMessage } from '../../services/errors.js';
import { skillsApi } from './api.js';

const loadTopics = (options) => skillsApi.search({ kind: 'TOPIC' }, options);

/**
 * Checkboxes for the active topic skills, for filtering challenges and tagging them.
 *
 * @param {object} props
 * @param {string[]} props.value the chosen keys
 * @param {(next: string[]) => void} props.onChange
 * @param {'id'|'slug'} props.keyBy which property of a skill identifies it
 * @param {object[]} [props.extra] chosen skills the list doesn't offer (retired ones)
 * @param {number} props.max
 */
export default function TopicPicker({ id, value, onChange, keyBy, extra = [], max, error }) {
  const { data: topics, error: loadError, reload } = useResource(loadTopics);

  const offered = topics ?? [];
  const known = new Set(offered.map((skill) => skill[keyBy]));
  // Chosen but not offered: show them, so they can be unticked.
  const others = value
    .filter((key) => topics && !known.has(key))
    .map((key) => {
      const skill = extra.find((s) => s[keyBy] === key);
      return { [keyBy]: key, name: `${skill?.name ?? key} (retired)` };
    });
  const full = value.length >= max;
  const toggle = (key) =>
    onChange(value.includes(key) ? value.filter((k) => k !== key) : [...value, key]);

  if (!topics) {
    return loadError ? (
      <div role="alert" className="space-y-2 text-sm text-danger">
        <p>Couldn't load the topics. {errorMessage(loadError)}</p>
        <Button variant="secondary" onClick={reload}>
          Try again
        </Button>
      </div>
    ) : (
      <p role="status" className="text-sm text-muted">
        Loading topics…
      </p>
    );
  }

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="sr-only">Topics</legend>
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        {[...offered, ...others].map((skill) => {
          const key = skill[keyBy];
          const checked = value.includes(key);
          return (
            <label key={key} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 size-4 accent-accent"
                checked={checked}
                disabled={!checked && full}
                onChange={() => toggle(key)}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
              />
              <span className="min-w-0 break-words">{skill.name}</span>
            </label>
          );
        })}
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-xs text-danger">
          {error}
        </p>
      ) : (
        <p className="text-xs text-muted">
          {full ? `That's the most you can choose (${max}).` : `Choose up to ${max}.`}
        </p>
      )}
    </fieldset>
  );
}
