import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Skeleton from '../../../components/Skeleton.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { formatDate } from '../../../utils/formatDate.js';
import { adminApi } from '../api.js';
import PageHeader from '../components/PageHeader.jsx';

function Skills() {
  const { data, error, loading, reload } = useResource(adminApi.skills);
  if (!data) {
    return loading ? (
      <Skeleton label="Loading skills…" lines={6} />
    ) : (
      <ErrorState title="Couldn't load skills" error={error} onRetry={reload} />
    );
  }
  if (data.length === 0) return <p className="text-sm text-muted">No skills are loaded.</p>;
  const categories = [...new Set(data.map((skill) => skill.category))];
  return categories.map((category) => (
    <Section key={category} title={category}>
      <ul className="divide-y divide-line text-sm">
        {data
          .filter((skill) => skill.category === category)
          .map((skill) => (
            <li key={skill.id} className="py-2">
              <p className="flex flex-wrap justify-between gap-2">
                <span className="font-medium">{skill.name}</span>
                <span className={skill.active ? 'text-muted' : 'text-warning'}>
                  {skill.active
                    ? 'Active'
                    : `Retired${skill.retiredAt ? ` ${formatDate(skill.retiredAt)}` : ''}`}
                </span>
              </p>
              <p className="text-xs break-words text-muted">
                {skill.slug} · {skill.assessable ? 'Assessable' : 'Claim only'} · Claims:{' '}
                {skill.claims} · Published challenges: {skill.publishedChallenges} · Students with
                evidence: {skill.evidenceRows}
              </p>
            </li>
          ))}
      </ul>
    </Section>
  ));
}

/** /admin/skills: read only. */
export default function SkillsPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Skills">
        Read only. The taxonomy is changed in the seed file and loaded with a command.
      </PageHeader>
      <Skills />
    </div>
  );
}
