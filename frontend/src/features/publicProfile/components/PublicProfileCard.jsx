import { GraduationCap, Info, MapPin } from 'lucide-react';
import Avatar from '../../../components/Avatar.jsx';
import EvidenceStatusBadge from '../../../components/EvidenceStatusBadge.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';

const LINK_LABELS = [
  ['github', 'GitHub'],
  ['linkedin', 'LinkedIn'],
  ['portfolio', 'Portfolio'],
];

function Block({ title, children }) {
  return (
    <section className="border-t border-line px-6 py-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Read-only view. Renders only the fields of the public API, named one by one. */
export default function PublicProfileCard({ profile }) {
  const { fullName, headline, bio, location, education, links, claimedSkills, disclaimer } =
    profile;
  const shownLinks = LINK_LABELS.filter(([key]) => links?.[key]);

  return (
    <article className="mx-auto max-w-3xl overflow-hidden rounded-lg border border-line bg-surface">
      <header className="flex flex-wrap items-start gap-4 p-6">
        <Avatar name={fullName} className="size-16 text-xl" />
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight break-words sm:text-2xl">
            {fullName}
          </h1>
          {headline && <p className="mt-1 text-sm">{headline}</p>}
          {location && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted">
              <MapPin className="size-3.5" aria-hidden="true" />
              {location}
            </p>
          )}
        </div>
      </header>

      {bio && (
        <Block title="About">
          <p className="text-sm whitespace-pre-line break-words text-muted">{bio}</p>
        </Block>
      )}

      {education && (
        <Block title="Education">
          <div className="flex gap-3 text-sm">
            <GraduationCap className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden="true" />
            <div>
              {education.institution && <p className="font-medium">{education.institution}</p>}
              <p className="text-muted">
                {[education.degree, education.fieldOfStudy].filter(Boolean).join(', ')}
              </p>
              {education.graduationYear && (
                <p className="text-muted">Graduation: {education.graduationYear}</p>
              )}
            </div>
          </div>
        </Block>
      )}

      {shownLinks.length > 0 && (
        <Block title="Links">
          <dl className="space-y-2 text-sm">
            {shownLinks.map(([key, label]) => (
              <div key={key} className="flex gap-3">
                <dt className="w-20 shrink-0 text-muted">{label}</dt>
                <dd className="min-w-0">
                  <ExternalLink href={links[key]} />
                </dd>
              </div>
            ))}
          </dl>
        </Block>
      )}

      <Block title="Claimed skills">
        <p className="flex gap-2 rounded-md border border-line bg-canvas px-3 py-2 text-sm text-muted">
          <Info className="mt-0.5 size-4 shrink-0 text-accent-2" aria-hidden="true" />
          {disclaimer}
        </p>
        {claimedSkills.length ? (
          <ul className="mt-3 divide-y divide-line">
            {claimedSkills.map((skill) => (
              <li
                key={skill.name}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div>
                  <p className="text-sm font-medium">{skill.name}</p>
                  <p className="text-xs text-muted">{skill.category}</p>
                </div>
                <EvidenceStatusBadge status={skill.evidenceStatus} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted">No skills listed yet.</p>
        )}
      </Block>
    </article>
  );
}
