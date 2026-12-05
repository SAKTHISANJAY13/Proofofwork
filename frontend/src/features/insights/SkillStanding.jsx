import { Link } from 'react-router';
import EvidenceStatusBadge from '../../components/EvidenceStatusBadge.jsx';
import Section from '../../components/Section.jsx';

/** In the order they are shown. Not a ranking of skills. */
const GROUPS = [
  { key: 'DEMONSTRATED', title: 'Demonstrated' },
  { key: 'PARTIAL', title: 'Partially demonstrated' },
  { key: 'FAILED', title: 'Attempted, none passed yet' },
  {
    key: 'NOT_ASSESSED',
    title: 'Not assessed yet',
    hint: 'There are no results, so nothing is known either way.',
  },
  {
    key: 'NOT_ASSESSABLE',
    title: 'Can’t be assessed here',
    hint: 'ProofWork has no challenges that test these.',
  },
];

function Skill({ skill }) {
  const hasPage = skill.claimed || skill.assessed > 0;
  const unreachable =
    !skill.demonstratedReachable && ['PARTIAL', 'FAILED', 'NOT_ASSESSED'].includes(skill.group);
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {hasPage ? (
          // A short name like "C++" gets a wider tap area without moving the text.
          <Link
            data-touch
            to={`/student/skills/${skill.slug}`}
            className="text-accent hover:underline"
          >
            {skill.name}
          </Link>
        ) : (
          <span>{skill.name}</span>
        )}
        {skill.status && <EvidenceStatusBadge status={skill.status} />}
        {skill.assessed > 0 && (
          <span className="text-muted">
            {skill.passed} of {skill.assessed} assessed passed
          </span>
        )}
      </div>
      {unreachable && (
        <p className="mt-0.5 text-xs text-muted">
          Demonstrated can’t be reached yet: there aren’t enough challenges.
        </p>
      )}
    </li>
  );
}

export default function SkillStanding({ skills }) {
  const groups = GROUPS.map((group) => ({
    ...group,
    skills: skills.filter((s) => s.group === group.key),
  })).filter((group) => group.skills.length > 0);

  return (
    <Section title="Where you stand" description="From your ProofWork results.">
      {groups.length === 0 ? (
        <p className="text-sm text-muted">There are no skills to show yet.</p>
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <div key={group.key}>
              <h3 className="text-sm font-medium">{group.title}</h3>
              {group.hint && <p className="text-xs text-muted">{group.hint}</p>}
              <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                {group.skills.map((skill) => (
                  <Skill key={skill.slug} skill={skill} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </Section>
  );
}
