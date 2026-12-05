import { Link } from 'react-router';
import EvidenceStatusBadge from '../../components/EvidenceStatusBadge.jsx';
import { buttonClass, CARD } from '../../components/styles.js';
import { useAuth } from '../auth/useAuth.js';
import { homePathFor } from '../auth/routing.js';

// Every statement here describes something that is built (docs/product-requirements.md,
// docs/evidence-rules.md). Add no numbers, names or promises that aren't.

const STEPS = [
  {
    title: 'Solve a coding challenge',
    text: 'Students write C++17 solutions to programming problems, in the browser.',
  },
  {
    title: 'The solution is graded',
    text: 'It is run against tests, including ones the student never sees.',
  },
  {
    title: 'The result becomes evidence',
    text: 'Published, versioned rules turn results into a status for each skill, traceable to the challenges behind it.',
  },
];

const STATUSES = [
  ['CLAIMED', 'The student listed the skill. Nothing has been verified.'],
  ['ASSESSED', 'Challenges were attempted and none passed yet.'],
  ['PARTIALLY_DEMONSTRATED', 'Some challenges passed.'],
  ['DEMONSTRATED', 'Every published requirement is met, including work above the easiest level.'],
];

const AUDIENCES = [
  {
    title: 'For students',
    points: [
      'See where each skill stands and what is still missing.',
      'Choose whether approved employers can find you.',
      'Share a public profile link, and revoke it at any time.',
    ],
  },
  {
    title: 'For employers',
    points: [
      'Approved organizations search discoverable students by skill and evidence.',
      'See which challenges were passed behind each status.',
      'Keep a team shortlist with private notes, and compare candidates side by side, without scores or rankings.',
    ],
  },
];

function Actions() {
  const { status, user } = useAuth();
  if (status === 'authenticated') {
    return (
      <Link to={homePathFor(user)} className={buttonClass('primary')}>
        Go to your workspace
      </Link>
    );
  }
  return (
    <div className="flex flex-wrap gap-3">
      <Link to="/register" className={buttonClass('primary')}>
        Start as a student
      </Link>
      <Link to="/register?role=EMPLOYER" className={buttonClass('secondary')}>
        Register as an employer
      </Link>
    </div>
  );
}

const heading = 'text-2xl font-semibold tracking-tight';

export default function HomePage() {
  return (
    <div className="space-y-14 py-4 sm:py-10">
      <section className="max-w-3xl space-y-5">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Don&rsquo;t just claim a skill. <span className="text-accent">Prove it.</span>
        </h1>
        <p className="text-lg text-muted">
          ProofWork turns graded coding challenges into skill evidence that can be traced back to
          its source, so students can show what they have done and employers can see why.
        </p>
        <Actions />
      </section>

      <section aria-labelledby="how" className="space-y-5">
        <div className="max-w-3xl">
          <h2 id="how" className={heading}>
            How verification works
          </h2>
          <p className="mt-2 text-sm text-muted">
            ProofWork is in development. Grading currently runs only on local development
            installations: it isn&rsquo;t offered as a hosted service yet.
          </p>
        </div>
        <ol className="grid gap-4 md:grid-cols-3">
          {STEPS.map((step, i) => (
            <li key={step.title} className={`${CARD} p-5`}>
              <p aria-hidden="true" className="text-sm font-semibold text-accent">
                Step {i + 1}
              </p>
              <h3 className="mt-1 font-semibold">{step.title}</h3>
              <p className="mt-2 text-sm text-muted">{step.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="statuses" className="space-y-5">
        <div className="max-w-3xl">
          <h2 id="statuses" className={heading}>
            A claim is never shown as proof
          </h2>
          <p className="mt-2 text-sm text-muted">
            Every skill carries one of four statuses, worked out from graded results. Nobody can set
            one by hand.
          </p>
        </div>
        <dl className={`${CARD} divide-y divide-line`}>
          {STATUSES.map(([status, text]) => (
            <div key={status} className="grid gap-1 px-5 py-4 sm:grid-cols-[14rem_1fr] sm:gap-4">
              <dt>
                <EvidenceStatusBadge status={status} />
              </dt>
              <dd className="text-sm text-muted">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="max-w-3xl text-sm text-muted">
          Challenges are not proctored: evidence shows what was submitted from an account, not who
          typed it.
        </p>
      </section>

      <section aria-label="Who it is for" className="grid gap-4 md:grid-cols-2">
        {AUDIENCES.map((audience) => (
          <div key={audience.title} className={`${CARD} p-6`}>
            <h2 className="text-lg font-semibold">{audience.title}</h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-muted">
              {audience.points.map((point) => (
                <li key={point}>{point}</li>
              ))}
            </ul>
          </div>
        ))}
      </section>
    </div>
  );
}
