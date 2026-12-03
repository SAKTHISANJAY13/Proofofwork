import { Link } from 'react-router';
import { Circle, CircleCheck } from 'lucide-react';
import Section from '../../../components/Section.jsx';

/**
 * The five-item checklist (20% each). This is PROFILE completeness only: it says
 * nothing about skill level and is never used as evidence. With `itemHref`, each
 * unfinished item links to where it is done.
 */
export default function CompletionCard({ completion, itemHref, children }) {
  const { percent, items } = completion;
  return (
    <Section
      title="Profile completion"
      description="How complete your profile is. It doesn't measure your skills."
    >
      <div className="flex items-center gap-3">
        <div
          role="progressbar"
          aria-label="Profile completion"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-2 flex-1 overflow-hidden rounded-full bg-elevated"
        >
          <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
        <span className="text-sm font-semibold tabular-nums">{percent}%</span>
      </div>
      <ul className="mt-4 space-y-2">
        {items.map((item) => {
          const Icon = item.done ? CircleCheck : Circle;
          return (
            <li key={item.key} className="flex items-start gap-2 text-sm">
              <Icon
                className={`mt-0.5 size-4 shrink-0 ${item.done ? 'text-success' : 'text-muted'}`}
                aria-hidden="true"
              />
              <span className={item.done ? 'text-muted' : ''}>
                {itemHref && !item.done ? (
                  <Link to={itemHref(item.key)} className="text-accent hover:underline">
                    {item.label}
                  </Link>
                ) : (
                  item.label
                )}
                <span className="sr-only">{item.done ? ' (done)' : ' (to do)'}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {children}
    </Section>
  );
}
