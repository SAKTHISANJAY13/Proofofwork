import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import { formatDate } from '../../../utils/formatDate.js';
import { PassedChallenges } from '../../candidates/components/CandidateSkill.jsx';
import RequirementList from '../../evidence/components/RequirementList.jsx';
import { CATEGORY_ORDER } from '../../skills/constants.js';

/** Every skill any of them has, in the taxonomy's order; never by strength. */
function skillRows(columns) {
  const bySlug = new Map();
  for (const column of columns) {
    for (const skill of column.data?.skills ?? []) bySlug.set(skill.slug, skill);
  }
  const all = [...bySlug.values()].sort((a, b) => a.name.localeCompare(b.name));
  return CATEGORY_ORDER.map((category) => ({
    category,
    skills: all.filter((s) => s.category === category),
  })).filter((group) => group.skills.length);
}

function Cell({ column, slug }) {
  const [open, setOpen] = useState(false);
  if (!column.data) return <span className="text-muted">—</span>;
  const skill = column.data.skills.find((s) => s.slug === slug);
  if (!skill) return <span className="text-muted">No evidence</span>;
  const { evidence, requirements } = skill;
  const name = column.data.fullName;
  return (
    <div className="space-y-1">
      <EvidenceStatusBadge status={skill.status} />
      {skill.status === 'CLAIMED' && <p className="text-muted">Claimed, not verified</p>}
      {evidence && (
        <>
          <p>
            {evidence.passed} of {evidence.assessed} passed
          </p>
          <p className="text-muted">
            Easy {evidence.passedByDifficulty.EASY}, Medium {evidence.passedByDifficulty.MEDIUM},
            Hard {evidence.passedByDifficulty.HARD}
          </p>
          {evidence.lastAssessedAt && (
            <p className="text-muted">Last assessed {formatDate(evidence.lastAssessedAt)}</p>
          )}
          {evidence.stale && <p className="text-warning">Over a year old</p>}
        </>
      )}
      {requirements.length > 0 && (
        <details>
          <summary className="cursor-pointer text-accent">What Demonstrated requires</summary>
          <div className="mt-2">
            <RequirementList requirements={requirements} />
          </div>
        </details>
      )}
      {evidence?.passed > 0 && (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-label={`${open ? 'Hide' : 'Show'} passed challenges of ${name} for ${skill.name}`}
            onClick={() => setOpen((v) => !v)}
            className="text-accent hover:underline pointer-coarse:min-h-11"
          >
            {open ? 'Hide' : 'Show'} challenges
          </button>
          {open && <PassedChallenges studentId={column.id} slug={slug} />}
        </>
      )}
    </div>
  );
}

const STICKY =
  'sticky left-0 z-10 w-28 border-r border-line bg-surface p-3 text-left align-top sm:w-40';

/** Whether the element holds more than fits across it. */
function useOverflows(ref, columns) {
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (el) setOverflows(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [ref, columns]);
  return overflows;
}

export default function ComparisonTable({ columns, onRemove, back }) {
  const groups = skillRows(columns);
  const disclaimer = columns.find((c) => c.data)?.data.disclaimer;
  const scroller = useRef(null);
  const overflows = useOverflows(scroller, columns);
  return (
    <>
      {overflows && (
        <p className="text-xs text-muted">
          Scroll the table sideways to see every candidate. The skill names stay in place.
        </p>
      )}
      {/* Scrolls sideways on a narrow screen, keeping rows and columns aligned. */}
      <div
        ref={scroller}
        role="region"
        aria-label="Comparison"
        tabIndex={0}
        className="overflow-x-auto rounded-lg border border-line bg-surface shadow-card"
      >
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className={STICKY}>
                Skill
              </th>
              {columns.map((column, i) => {
                const name = column.data?.fullName ?? `Candidate ${i + 1}`;
                return (
                  <th key={column.id} scope="col" className="min-w-44 p-3 text-left align-top">
                    <div className="flex items-start justify-between gap-2">
                      {column.data ? (
                        <Link
                          to={`/employer/candidates/${column.id}`}
                          state={{ from: back }}
                          className="text-sm font-semibold break-words hover:underline"
                        >
                          {name}
                        </Link>
                      ) : (
                        <span className="text-sm font-semibold">{name}</span>
                      )}
                      <button
                        type="button"
                        data-touch
                        onClick={() => onRemove(column.id)}
                        aria-label={`Remove ${name} from the comparison`}
                        className="rounded p-1 text-muted hover:text-fg"
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </div>
                    {column.problem && (
                      <p className="mt-1 font-normal text-warning">{column.problem}</p>
                    )}
                    {column.data?.headline && (
                      <p className="mt-1 font-normal break-words text-muted">
                        {column.data.headline}
                      </p>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {groups.map(({ category, skills }) => (
              <Fragment key={category}>
                <tr className="border-b border-line bg-canvas">
                  <th colSpan={columns.length + 1} scope="colgroup" className="p-2 text-left">
                    <span className="sticky left-2">{category}</span>
                  </th>
                </tr>
                {skills.map((skill) => (
                  <tr key={skill.slug} className="border-b border-line">
                    <th scope="row" className={`${STICKY} font-medium`}>
                      {skill.name}
                    </th>
                    {columns.map((column) => (
                      <td key={column.id} className="p-3 align-top">
                        <Cell column={column} slug={skill.slug} />
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {groups.length === 0 && <p className="text-sm text-muted">No skills to compare.</p>}
      {disclaimer && <p className="text-xs text-muted">{disclaimer}</p>}
    </>
  );
}
