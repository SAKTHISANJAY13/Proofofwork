import { CircleCheck, CircleDashed } from 'lucide-react';
import { requirementLabel } from '../sentences.js';

/** What Demonstrated requires, and where a student stands, as the server worked out. */
export default function RequirementList({ requirements }) {
  return (
    <ul className="space-y-2 text-sm">
      {requirements.map((r) => {
        const Icon = r.met ? CircleCheck : CircleDashed;
        return (
          <li key={r.key} className="flex gap-2">
            <Icon
              className={`mt-0.5 size-4 shrink-0 ${r.met ? 'text-success' : 'text-muted'}`}
              aria-hidden="true"
            />
            <span>
              {requirementLabel(r)}
              <span className="block text-xs text-muted">
                {r.met ? 'Met' : 'Not met'}: {r.actual} of {r.required}
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
