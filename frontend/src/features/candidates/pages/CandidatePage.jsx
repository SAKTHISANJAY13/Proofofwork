import { useCallback } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import Detail from '../../../components/Detail.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import NotesPanel from '../../shortlist/components/NotesPanel.jsx';
import SaveButton from '../../shortlist/components/SaveButton.jsx';
import { useDrafts } from '../../shortlist/useDrafts.js';
import { candidatesApi } from '../api.js';
import CandidateError from '../CandidateError.jsx';
import CandidateSkill from '../components/CandidateSkill.jsx';
import { readSearch, toSearch } from '../filters.js';

const LINKS = [
  ['github', 'GitHub'],
  ['linkedin', 'LinkedIn'],
  ['portfolio', 'Portfolio'],
];

/** Strongest evidence first; claims last and apart, so they can't read as evidence. */
const GROUPS = [
  ['DEMONSTRATED', 'Demonstrated'],
  ['PARTIALLY_DEMONSTRATED', 'Partially demonstrated'],
  ['ASSESSED', 'Assessed'],
  ['CLAIMED', 'Claimed only, not verified'],
];

function Skills({ studentId, skills }) {
  if (skills.length === 0) return <p className="text-sm text-muted">No skills listed.</p>;
  return (
    <div className="space-y-5">
      {GROUPS.map(([status, title]) => {
        const group = skills.filter((s) => s.status === status);
        if (!group.length) return null;
        return (
          <div
            key={status}
            // A claim is boxed apart, so it can't be read as part of the evidence.
            className={
              status === 'CLAIMED'
                ? 'rounded-md border border-dashed border-control bg-canvas px-4 pt-3'
                : 'rounded-md border border-line px-4 pt-3'
            }
          >
            <h3 className="text-sm font-semibold">{title}</h3>
            <ul className="divide-y divide-line">
              {group.map((skill) => (
                <CandidateSkill key={skill.slug} studentId={studentId} skill={skill} />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function Candidate({ studentId, back }) {
  const load = useCallback((options) => candidatesApi.get(studentId, options), [studentId]);
  const { data, error, loading, reload, setData } = useResource(load);
  const drafts = useDrafts();

  if (!data) {
    return loading ? (
      <Skeleton label="Loading candidate…" lines={6} />
    ) : (
      <CandidateError
        title="Couldn't load this candidate"
        error={error}
        onRetry={reload}
        back={back}
      />
    );
  }
  const education = data.education;
  const details = [
    ['Location', data.location],
    [
      'Education',
      education &&
        [education.institution, education.degree, education.fieldOfStudy, education.graduationYear]
          .filter(Boolean)
          .join(', '),
    ],
    ...LINKS.map(([key, label]) => [
      label,
      data.links[key] && <ExternalLink href={data.links[key]} />,
    ]),
  ].filter(([, value]) => value);
  return (
    <>
      <Section
        title={data.fullName}
        description={data.headline ?? undefined}
        actions={
          <SaveButton
            studentId={studentId}
            name={data.fullName}
            saved={data.saved}
            hasDraft={drafts(studentId).dirty}
            onChange={(saved) => setData((current) => ({ ...current, saved }))}
          />
        }
      >
        {details.length > 0 ? (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {details.map(([label, value]) => (
              <Detail key={label} label={label}>
                {value}
              </Detail>
            ))}
          </dl>
        ) : (
          !data.bio && <p className="text-sm text-muted">No other profile details added.</p>
        )}
        {data.bio && (
          <div className={details.length ? 'mt-4 border-t border-line pt-4' : ''}>
            <p className="max-w-3xl text-sm break-words whitespace-pre-line text-muted">
              {data.bio}
            </p>
          </div>
        )}
      </Section>
      <div className={`grid items-start gap-6 ${data.saved ? 'xl:grid-cols-3' : ''}`}>
        <div className="min-w-0 xl:col-span-2">
          <Section title="Skills" description={data.disclaimer}>
            <Skills studentId={studentId} skills={data.skills} />
          </Section>
        </div>
        {data.saved && (
          <div className="min-w-0">
            <Section title="Private notes">
              <NotesPanel
                studentId={studentId}
                name={data.fullName}
                onDirty={drafts(studentId).onDirty}
              />
            </Section>
          </div>
        )}
      </div>
    </>
  );
}

/** /employer/candidates/:studentId */
export default function CandidatePage() {
  const { studentId } = useParams();
  const { state } = useLocation();
  // The search the visitor came from, read again so only known filters survive.
  const search = toSearch(readSearch(new URLSearchParams(state?.search))).toString();
  // Or the shortlist or comparison, if that is where they came from.
  const from = /^\/employer\/shortlist(\/compare)?(\?|$)/.test(state?.from) ? state.from : null;
  const back = from ?? (search ? `/employer/candidates?${search}` : '/employer/candidates');
  let label = 'Back to search';
  if (from) label = from.includes('/compare') ? 'Back to comparison' : 'Back to shortlist';
  return (
    <>
      <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link to={back} className="text-accent hover:underline">
          {label}
        </Link>
        {!from && (
          <Link to="/employer/shortlist" className="text-accent hover:underline">
            Go to shortlist
          </Link>
        )}
      </p>
      <Candidate key={studentId} studentId={studentId} back={back} />
    </>
  );
}
