import { Link } from 'react-router';
import { ArrowRight } from 'lucide-react';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import { CARD } from '../../../components/styles.js';
import { formatDate } from '../../../utils/formatDate.js';
import SaveButton from '../../shortlist/components/SaveButton.jsx';

const passed = (n) => `${n} ${n === 1 ? 'challenge' : 'challenges'} passed`;

/**
 * One search result: only what the search returns. The name is the one link, and
 * covers the whole card. `search` is kept so the way back restores the filters.
 */
export default function CandidateCard({ candidate, search, onSaved }) {
  const education = [candidate.institution, candidate.graduationYear].filter(Boolean).join(' · ');
  return (
    <li className={`${CARD} relative p-5 focus-within:border-accent hover:border-accent`}>
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
        <div className="min-w-0 sm:flex-1">
          <h3 className="text-base font-semibold break-words">
            <Link
              to={`/employer/candidates/${candidate.studentId}`}
              state={{ search }}
              className="after:absolute after:inset-0 hover:underline"
            >
              {candidate.fullName}
            </Link>
          </h3>
          {candidate.headline && <p className="mt-1 text-sm break-words">{candidate.headline}</p>}
          {education && <p className="mt-1 text-xs break-words text-muted">{education}</p>}
        </div>
        {/* Above the stretched link, so it can be pressed. */}
        <SaveButton
          studentId={candidate.studentId}
          name={candidate.fullName}
          saved={candidate.saved}
          onChange={onSaved}
          className="relative z-10 sm:shrink-0"
        />
      </div>
      <ul aria-label={`Matching skills of ${candidate.fullName}`} className="mt-3 space-y-2">
        {candidate.matchedSkills.map((skill) => (
          <li
            key={skill.slug}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line pt-2"
          >
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm font-medium">{skill.name}</span>
              <EvidenceStatusBadge status={skill.status} />
            </span>
            <span className="text-xs text-muted">
              {passed(skill.uniquePassed)}
              {skill.lastAssessedAt && ` · Last assessed ${formatDate(skill.lastAssessedAt)}`}
            </span>
          </li>
        ))}
      </ul>
      {/* A hint for sighted users; the link above is what is announced. */}
      <p aria-hidden="true" className="mt-3 flex items-center gap-1.5 text-sm text-accent">
        View evidence <ArrowRight className="size-4" />
      </p>
    </li>
  );
}
