import { Link } from 'react-router';
import { standingSentence } from '../sentences.js';

/** The sentence under a skill, and the way to the work behind it. */
export default function SkillStanding({ entry }) {
  const sentence = standingSentence(entry);
  if (!sentence) return null;
  return (
    <p className="mt-1 text-xs text-muted">
      {sentence}
      {entry.evidence?.stale && ' The latest assessment is over a year old.'}{' '}
      <Link
        to={`/student/skills/${entry.skill.slug}`}
        className="text-accent hover:underline"
        aria-label={`View evidence for ${entry.skill.name}`}
      >
        View evidence
      </Link>
    </p>
  );
}
