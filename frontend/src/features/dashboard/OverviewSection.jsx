import Section from '../../components/Section.jsx';

/**
 * The headline numbers, each one from the server. A number whose request hasn't
 * answered is shown as missing, never as zero.
 */
export default function OverviewSection({ profile, evidence }) {
  const totals = evidence.data?.totals;
  const waiting = (resource) => (resource.loading ? 'Loading' : 'Unavailable');
  const figures = [
    {
      label: 'Profile complete',
      value: profile.data ? `${profile.data.completion.percent}%` : null,
      source: profile,
    },
    { label: 'Skills claimed', value: totals?.claimed, source: evidence },
    { label: 'Skills assessed', value: totals?.assessed, source: evidence },
    { label: 'Skills demonstrated', value: totals?.demonstrated, source: evidence },
    { label: 'Challenges passed', value: totals?.passedChallenges, source: evidence },
  ];

  return (
    <Section
      title="Overview"
      description="Claimed is what you say about yourself. Assessed counts every skill with graded work, whatever its status."
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-5">
        {figures.map(({ label, value, source }) => (
          <div key={label} className="flex flex-col-reverse justify-end gap-1">
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-xl font-semibold tabular-nums">
              {value ?? (
                <>
                  <span aria-hidden="true">–</span>
                  <span className="sr-only">{waiting(source)}</span>
                </>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}
