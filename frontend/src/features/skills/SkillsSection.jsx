import { useCallback, useState } from 'react';
import Alert from '../../components/Alert.jsx';
import Button from '../../components/Button.jsx';
import EvidenceStatusBadge from '../../components/EvidenceStatusBadge.jsx';
import ErrorState from '../../components/ErrorState.jsx';
import Section from '../../components/Section.jsx';
import Spinner from '../../components/Spinner.jsx';
import { useResource } from '../../hooks/useResource.js';
import { errorMessage } from '../../services/errors.js';
import { evidenceApi } from '../evidence/api.js';
import CalculationNotice from '../evidence/components/CalculationNotice.jsx';
import SkillStanding from '../evidence/components/SkillStanding.jsx';
import { studentsApi } from '../students/api.js';
import ClaimedSkillsList from './ClaimedSkillsList.jsx';
import { CATEGORY_ORDER, MAX_CLAIMED_SKILLS } from './constants.js';
import SkillPicker from './SkillPicker.jsx';

const order = (claim) => CATEGORY_ORDER.indexOf(claim.skill.category);
const sortClaims = (claims) =>
  [...claims].sort((a, b) => order(a) - order(b) || a.skill.name.localeCompare(b.skill.name));

/** Assessed work for skills the student hasn't claimed. */
function UnclaimedEvidence({ entries }) {
  if (!entries.length) return null;
  return (
    <div>
      <h3 className="mb-3 text-sm font-medium">Assessed but not claimed</h3>
      <ul className="divide-y divide-line rounded-md border border-line">
        {entries.map((entry) => (
          <li key={entry.skill.id} className="px-3 py-2.5">
            <p className="text-sm font-medium break-words">{entry.skill.name}</p>
            <EvidenceStatusBadge status={entry.status} />
            <SkillStanding entry={entry} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Claimed (self-declared) skills. Status is set by the server; nothing here changes it. */
export default function SkillsSection({ onClaimsChanged }) {
  const claims = useResource(studentsApi.listClaims);
  const evidence = useResource(evidenceApi.summary);
  const reloadEvidence = evidence.reload;
  const [pending, setPending] = useState(() => new Set());
  const [message, setMessage] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const { setData, reload } = claims;

  const setBusy = useCallback((id, busy) => {
    setPending((current) => {
      const next = new Set(current);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  async function claim(skill) {
    setMessage(null);
    setBusy(skill.id, true);
    try {
      const created = await studentsApi.claimSkill(skill.id);
      setData((list = []) => sortClaims([...list.filter((c) => c.skill.id !== skill.id), created]));
      reloadEvidence();
      onClaimsChanged();
    } catch (error) {
      if (error.code === 'ALREADY_CLAIMED') {
        setMessage({ tone: 'info', text: `You already claim ${skill.name}.` });
      } else if (error.code === 'CLAIM_LIMIT') {
        setMessage({ tone: 'warning', text: error.message });
      } else if (error.code === 'SKILL_INACTIVE' || error.code === 'NOT_FOUND') {
        setMessage({ tone: 'warning', text: `${skill.name} is no longer available to claim.` });
        setRefreshKey((k) => k + 1); // the search results are out of date
      } else {
        setMessage({ tone: 'error', text: errorMessage(error) });
      }
      reload();
      onClaimsChanged();
    } finally {
      setBusy(skill.id, false);
    }
  }

  async function remove(skill) {
    if (
      !skill.active &&
      !window.confirm(`${skill.name} has been retired, so you can't add it again. Remove it?`)
    ) {
      return;
    }
    setMessage(null);
    setBusy(skill.id, true);
    try {
      await studentsApi.unclaimSkill(skill.id);
      setData((list = []) => list.filter((c) => c.skill.id !== skill.id));
      reloadEvidence();
    } catch (error) {
      if (error.code !== 'NOT_CLAIMED') setMessage({ tone: 'error', text: errorMessage(error) });
      reload();
    } finally {
      setBusy(skill.id, false);
      onClaimsChanged();
    }
  }

  const list = claims.data;
  const entries = evidence.data?.skills ?? [];
  // A claim made or removed a moment ago is newer than the loaded evidence.
  const claimedIds = new Set(list?.map((c) => c.skill.id));
  const byId = new Map(entries.map((e) => [e.skill.id, e]));
  const unclaimed = entries.filter((e) => e.evidence && !claimedIds.has(e.skill.id));
  const refresh = () => {
    reload();
    reloadEvidence();
  };
  const count = list?.length ?? 0;
  const adding = [...pending].filter((id) => !list?.some((c) => c.skill.id === id)).length;

  return (
    <Section
      title="Skills"
      description="Claiming a skill is self-reported. Its status changes only through automatic grading of the challenges you solve."
      actions={
        list && (
          <span className="text-sm text-muted tabular-nums">
            {count} / {MAX_CLAIMED_SKILLS} claimed
          </span>
        )
      }
    >
      {!list && claims.loading && <Spinner label="Loading your skills…" />}
      {!list && claims.error && (
        <ErrorState title="Couldn't load your skills" error={claims.error} onRetry={reload} />
      )}
      {list && (
        <div className="space-y-5">
          {message && (
            <Alert tone={message.tone} onDismiss={() => setMessage(null)}>
              {message.text}
            </Alert>
          )}
          {claims.error && <Alert tone="error">{errorMessage(claims.error)}</Alert>}
          <CalculationNotice calculation={evidence.data?.calculation} onRefresh={refresh} />
          {evidence.error && (
            <Alert tone="warning" title="Couldn't load your evidence details">
              <span className="flex flex-wrap items-center justify-between gap-3">
                {errorMessage(evidence.error)}
                <Button variant="secondary" onClick={reloadEvidence}>
                  Retry
                </Button>
              </span>
            </Alert>
          )}
          <SkillPicker
            claimedIds={claimedIds}
            pendingIds={pending}
            limitReached={count + adding >= MAX_CLAIMED_SKILLS}
            onClaim={claim}
            refreshKey={refreshKey}
          />
          <div>
            <h3 className="mb-3 text-sm font-medium">Your claimed skills</h3>
            <ClaimedSkillsList
              claims={list}
              evidence={byId}
              pendingIds={pending}
              onRemove={remove}
            />
          </div>
          <UnclaimedEvidence entries={unclaimed} />
        </div>
      )}
    </Section>
  );
}
