import { useCallback } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import Detail from '../../../components/Detail.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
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
          <div key={status}>
            <h3 className="text-sm font-semibold text-muted">{title}</h3>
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
  const { data, error, loading, reload } = useResource(load);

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
  return (
    <>
      <Section title={data.fullName} description={data.headline ?? undefined}>
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Location">{data.location}</Detail>
          <Detail label="Education">
            {education &&
              [
                education.institution,
                education.degree,
                education.fieldOfStudy,
                education.graduationYear,
              ]
                .filter(Boolean)
                .join(', ')}
          </Detail>
          {LINKS.map(([key, label]) => (
            <Detail key={key} label={label}>
              {data.links[key] && <ExternalLink href={data.links[key]} />}
            </Detail>
          ))}
        </dl>
        {data.bio && (
          <p className="mt-4 text-sm whitespace-pre-line break-words text-muted">{data.bio}</p>
        )}
      </Section>
      <Section title="Skills" description={data.disclaimer}>
        <Skills studentId={studentId} skills={data.skills} />
      </Section>
    </>
  );
}

/** /employer/candidates/:studentId */
export default function CandidatePage() {
  const { studentId } = useParams();
  const { state } = useLocation();
  // The search the visitor came from, read again so only known filters survive.
  const search = toSearch(readSearch(new URLSearchParams(state?.search))).toString();
  const back = search ? `/employer/candidates?${search}` : '/employer/candidates';
  return (
    <>
      <Link to={back} className="inline-block text-sm text-accent hover:underline">
        Back to search
      </Link>
      <Candidate key={studentId} studentId={studentId} back={back} />
    </>
  );
}
