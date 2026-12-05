import { Link } from 'react-router';
import DifficultyBadge from '../../components/DifficultyBadge.jsx';

/** Suggested challenges. Everything is rendered as plain text, AI reasons included. */
export default function RecommendationList({ items, empty }) {
  if (items.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-4">
      {items.map((item) => (
        <li key={item.slug} className="border-t border-line pt-4 first:border-t-0 first:pt-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Link
              to={`/challenges/${item.slug}`}
              className="min-w-0 text-sm font-medium break-words text-accent hover:underline"
            >
              {item.title}
            </Link>
            <DifficultyBadge difficulty={item.difficulty} />
            <span className="text-xs text-muted">{item.skills.map((s) => s.name).join(', ')}</span>
          </div>
          <p className="mt-1 text-sm break-words">{item.reason}</p>
          <p className="mt-1 text-xs break-words text-muted">Based on: {item.evidence}</p>
        </li>
      ))}
    </ul>
  );
}
