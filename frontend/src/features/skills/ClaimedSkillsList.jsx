import { X } from 'lucide-react';
import EvidenceStatusBadge from '../../components/EvidenceStatusBadge.jsx';
import SkillStanding from '../evidence/components/SkillStanding.jsx';
import { CATEGORY_ORDER } from './constants.js';

/** `evidence` maps a skill id to the server's entry for it, once loaded. */
export default function ClaimedSkillsList({ claims, evidence, pendingIds, onRemove }) {
  if (!claims.length) {
    return (
      <p className="text-sm text-muted">
        You haven't claimed any skills yet. Search above to add the ones you work with.
      </p>
    );
  }
  const groups = CATEGORY_ORDER.map((category) => ({
    category,
    items: claims.filter((c) => c.skill.category === category),
  })).filter((g) => g.items.length);

  return (
    <div className="space-y-4">
      {groups.map(({ category, items }) => (
        <div key={category}>
          <h4 className="text-xs font-medium tracking-wide text-muted uppercase">{category}</h4>
          <ul className="mt-2 divide-y divide-line rounded-md border border-line">
            {items.map(({ skill, evidenceStatus }) => (
              <li key={skill.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium break-words">{skill.name}</p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                    <EvidenceStatusBadge status={evidenceStatus} />
                    {!skill.active && (
                      <span className="text-warning">Retired: can't be re-added</span>
                    )}
                    {skill.active && !skill.assessable && <span>Not yet assessable</span>}
                  </p>
                  {evidence.has(skill.id) && <SkillStanding entry={evidence.get(skill.id)} />}
                </div>
                <button
                  type="button"
                  data-touch
                  onClick={() => onRemove(skill)}
                  disabled={pendingIds.has(skill.id)}
                  aria-label={`Remove ${skill.name}`}
                  className="rounded-md p-1.5 text-muted hover:bg-elevated hover:text-fg disabled:opacity-50"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
