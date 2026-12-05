import { X } from 'lucide-react';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Select from '../../../components/Select.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { skillsApi } from '../../skills/api.js';
import { CATEGORY_ORDER } from '../../skills/constants.js';
import { MAX_SKILLS, STATUS_OPTIONS } from '../filters.js';

const loadSkills = (options) => skillsApi.search({}, options);

/** The chosen skills, each removable, including any the list below doesn't offer. */
function Chosen({ slugs, names, onRemove, onReset }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted">Searching for:</span>
      <ul aria-label="Chosen skills" className="flex flex-wrap gap-2">
        {slugs.map((slug) => (
          <li key={slug}>
            <button
              type="button"
              onClick={() => onRemove(slug)}
              aria-label={`Remove ${names.get(slug) ?? slug}`}
              className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-1 break-all hover:bg-elevated pointer-coarse:min-h-11"
            >
              {names.get(slug) ?? slug}
              <X className="size-3.5 shrink-0" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <Button variant="secondary" onClick={onReset}>
        Reset filters
      </Button>
    </div>
  );
}

/**
 * Skills from the platform's taxonomy that graded challenges can assess, and the
 * minimum status. Skills that can't be assessed could never match.
 */
export default function SearchFilters({ search, onChange, onReset }) {
  const { data, error, loading, reload } = useResource(loadSkills);
  const assessable = data?.filter((s) => s.assessable) ?? [];
  const names = new Map(assessable.map((s) => [s.slug, s.name]));
  const full = search.skills.length >= MAX_SKILLS;
  const toggle = (slug, on) =>
    onChange({
      ...search,
      skills: on ? [...search.skills, slug] : search.skills.filter((s) => s !== slug),
    });

  return (
    <Section title="Filters" description={`Choose 1 to ${MAX_SKILLS} skills.`}>
      {!data && loading && <Skeleton label="Loading skills…" />}
      {!data && !loading && (
        <ErrorState title="Couldn't load skills" error={error} onRetry={reload} />
      )}
      {data && (
        <div className="space-y-5">
          {search.skills.length > 0 && (
            <Chosen
              slugs={search.skills}
              names={names}
              onRemove={(slug) => toggle(slug, false)}
              onReset={onReset}
            />
          )}
          <Select
            id="status"
            label="Minimum status, for every chosen skill"
            options={STATUS_OPTIONS}
            hint={STATUS_OPTIONS.find((o) => o.value === search.status)?.hint}
            value={search.status}
            onChange={(e) => onChange({ ...search, status: e.target.value })}
          />
          {CATEGORY_ORDER.map((category) => {
            const skills = assessable.filter((s) => s.category === category);
            if (!skills.length) return null;
            return (
              <fieldset key={category}>
                <legend className="text-sm font-medium">{category}</legend>
                <div className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-1">
                  {skills.map((skill) => {
                    const checked = search.skills.includes(skill.slug);
                    return (
                      <label key={skill.slug} className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 accent-accent"
                          checked={checked}
                          disabled={!checked && full}
                          onChange={(e) => toggle(skill.slug, e.target.checked)}
                        />
                        {skill.name}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            );
          })}
        </div>
      )}
    </Section>
  );
}
