import { useState } from 'react';
import Alert from '../../components/Alert.jsx';
import Button from '../../components/Button.jsx';
import Section from '../../components/Section.jsx';
import { useSubmit } from '../../hooks/useSubmit.js';
import { errorMessage } from '../../services/errors.js';
import { formatDate } from '../../utils/formatDate.js';
import { insightsApi } from './api.js';
import RecommendationList from './RecommendationList.jsx';

const problem = (error) =>
  error.code === 'RATE_LIMITED'
    ? 'You’ve reached the limit for generating guidance. Try again later.'
    : errorMessage(error);

function Consent({ provider, onAgree, submitting }) {
  const [agreed, setAgreed] = useState(false);
  return (
    <div className="space-y-3 text-sm">
      <p>
        To write this, ProofWork sends the following to {provider}, an outside AI company: your
        skill names, statuses and counts, and the titles, difficulty, tags and outcomes of
        challenges.
      </p>
      <p className="text-muted">
        Your name, email, profile text and code are not sent. {provider} keeps requests for a
        limited time under its own terms. You can delete the guidance and withdraw at any time.
      </p>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={agreed}
          onChange={(event) => setAgreed(event.target.checked)}
        />
        <span>I am 18 or older, and I agree to this.</span>
      </label>
      <Button onClick={onAgree} disabled={!agreed} loading={submitting}>
        Generate guidance
      </Button>
    </div>
  );
}

function Analysis({ ai }) {
  const { analysis } = ai;
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">
        AI-generated guidance based on your evidence on {formatDate(ai.generatedAt)}. It can be
        wrong, and it changes no result or status.
      </p>
      {ai.state === 'OUTDATED' && (
        <Alert tone="warning" title="Out of date">
          Your results or the available challenges have changed since this was written.
        </Alert>
      )}
      <p className="text-sm break-words">{analysis.summary}</p>
      {analysis.skillNotes.length > 0 && (
        <dl className="space-y-2 text-sm">
          {analysis.skillNotes.map((note) => (
            <div key={note.slug}>
              <dt className="font-medium">{note.name}</dt>
              <dd className="break-words text-muted">{note.note}</dd>
            </div>
          ))}
        </dl>
      )}
      {analysis.recommendations.length > 0 && (
        <RecommendationList items={analysis.recommendations} />
      )}
    </div>
  );
}

/**
 * The AI half of the page. The server says what state it is in; nothing here decides
 * what is current.
 */
export default function AiGuidance({ ai, onGenerated, onChanged }) {
  const [generate, generating] = useSubmit(insightsApi.generate);
  const [remove, removing] = useSubmit(insightsApi.remove);

  async function run(consentVersion) {
    const { ok, result } = await generate(consentVersion);
    if (ok) onGenerated(result);
    // The refusal may mean the page is behind (new results, consent withdrawn).
    else onChanged();
  }

  async function withdraw() {
    if (!window.confirm('Delete your AI guidance and withdraw your agreement?')) return;
    if ((await remove()).ok) onChanged();
  }

  const error = generating.error ?? removing.error;
  const ready = ai.state !== 'UNAVAILABLE' && !ai.blocked;

  return (
    <Section title="AI explanation">
      <div className="space-y-4">
        {ai.state === 'UNAVAILABLE' && (
          <p className="text-sm text-muted">
            AI explanations aren’t available. Everything else on this page works without them.
          </p>
        )}
        {ai.blocked === 'EVIDENCE_PENDING' && (
          <Alert title="Your evidence is being recalculated">
            <span className="flex flex-wrap items-center justify-between gap-3">
              Guidance can be generated once that finishes.
              <Button variant="secondary" onClick={onChanged}>
                Check again
              </Button>
            </span>
          </Alert>
        )}
        {ai.blocked === 'NOTHING_TO_ANALYZE' && (
          <p className="text-sm text-muted">
            There’s nothing to explain yet. This needs at least one result from a solution you
            submit.
          </p>
        )}
        {ai.analysis && <Analysis ai={ai} />}
        {error && <Alert tone="error">{problem(error)}</Alert>}
        {generating.submitting && (
          <p role="status" className="text-sm text-muted">
            Writing your guidance. This can take up to a minute…
          </p>
        )}
        {ready && ai.state === 'CONSENT_REQUIRED' && (
          <Consent
            provider={ai.provider}
            submitting={generating.submitting}
            onAgree={() => run(ai.consentVersion)}
          />
        )}
        {ready && (ai.state === 'NOT_GENERATED' || ai.state === 'OUTDATED') && (
          <Button onClick={() => run()} loading={generating.submitting}>
            {ai.state === 'OUTDATED' ? 'Refresh guidance' : 'Generate guidance'}
          </Button>
        )}
        {ai.consented && (
          <Button variant="ghost" onClick={withdraw} loading={removing.submitting}>
            Delete AI guidance and withdraw
          </Button>
        )}
      </div>
    </Section>
  );
}
