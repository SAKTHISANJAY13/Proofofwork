import { Link } from 'react-router';
import EvidenceStatusBadge from '../../components/EvidenceStatusBadge.jsx';
import Section from '../../components/Section.jsx';
import CalculationNotice from '../evidence/components/CalculationNotice.jsx';
import SkillStanding from '../evidence/components/SkillStanding.jsx';
import ResourcePanel from './ResourcePanel.jsx';

/** Strongest first. The statuses themselves are the server's. */
const GROUPS = ['DEMONSTRATED', 'PARTIALLY_DEMONSTRATED', 'ASSESSED', 'CLAIMED'];

function SkillRow({ entry }) {
  const { skill, claimed } = entry;
  return (
    <li className="px-3 py-2.5">
      <p className="text-sm font-medium break-words">
        {skill.name}
        {!skill.active && <span className="font-normal text-muted"> (retired)</span>}
      </p>
      <p className="text-xs text-muted">{claimed ? 'Claimed by you' : 'Not claimed'}</p>
      {skill.assessable ? (
        <SkillStanding entry={entry} />
      ) : (
        <p className="mt-1 text-xs text-muted">Not yet assessable.</p>
      )}
    </li>
  );
}

function Skills({ data, onRefresh }) {
  if (data.skills.length === 0) {
    // A first result may still be on its way: don't send the student to solve one.
    if (data.calculation.pending) {
      return <CalculationNotice calculation={data.calculation} onRefresh={onRefresh} />;
    }
    return (
      <p className="text-sm text-muted">
        No skills yet. Claim some on{' '}
        <Link to="/student/profile#skills" className="text-accent hover:underline">
          your profile
        </Link>
        , or{' '}
        <Link to="/challenges" className="text-accent hover:underline">
          solve a challenge
        </Link>{' '}
        to start building evidence.
      </p>
    );
  }
  return (
    <>
      <CalculationNotice calculation={data.calculation} onRefresh={onRefresh} />
      {GROUPS.map((status) => {
        const entries = data.skills.filter((entry) => entry.status === status);
        if (!entries.length) return null;
        return (
          <div key={status} className="space-y-2">
            <h3>
              <EvidenceStatusBadge status={status} />
            </h3>
            <ul className="divide-y divide-line rounded-md border border-line">
              {entries.map((entry) => (
                <SkillRow key={entry.skill.id} entry={entry} />
              ))}
            </ul>
          </div>
        );
      })}
      <p className="text-xs text-muted">{data.disclaimer}</p>
    </>
  );
}

export default function SkillEvidenceSection({ evidence }) {
  return (
    <Section
      title="Skill evidence"
      description="Claimed: you listed it. Assessed: you attempted challenges and passed none yet. Partially demonstrated: you passed some. Demonstrated: you met every requirement."
    >
      <ResourcePanel
        resource={evidence}
        loadingLabel="Loading your skill evidence…"
        errorTitle="Couldn't load your skill evidence"
      >
        {(data) => <Skills data={data} onRefresh={evidence.reload} />}
      </ResourcePanel>
    </Section>
  );
}
