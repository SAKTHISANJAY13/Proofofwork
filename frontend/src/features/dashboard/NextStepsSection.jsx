import { Link } from 'react-router';
import { ArrowRight } from 'lucide-react';
import Section from '../../components/Section.jsx';
import Skeleton from '../../components/Skeleton.jsx';
import { nextSteps } from './nextSteps.js';

export default function NextStepsSection({ profile, evidence, submissions }) {
  const resources = [profile, evidence, submissions];
  // Wait for all three to answer, so the list doesn't reorder as they arrive.
  const waiting = resources.some((r) => !r.data && r.loading);
  const failed = resources.some((r) => !r.data && r.error);
  const steps = waiting
    ? []
    : nextSteps({
        profile: profile.data,
        evidence: evidence.data,
        submissions: submissions.data?.items,
      });

  return (
    <Section title="Next steps">
      {waiting && <Skeleton label="Working out your next steps…" lines={2} />}
      {!waiting && steps.length > 0 && (
        <ul className="space-y-2">
          {steps.map((step) => (
            <li key={step.key}>
              <Link
                to={step.to}
                className="flex items-start gap-2 text-sm text-accent hover:underline"
              >
                <ArrowRight className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 break-words">{step.text}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {!waiting && steps.length === 0 && (
        <p className="text-sm text-muted">
          {failed
            ? 'Some of your information didn’t load, so there are no suggestions yet.'
            : 'Nothing is waiting for you right now.'}
        </p>
      )}
    </Section>
  );
}
