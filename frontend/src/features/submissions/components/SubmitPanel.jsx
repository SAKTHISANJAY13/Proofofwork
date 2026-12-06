import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import Select from '../../../components/Select.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage, fieldErrors } from '../../../services/errors.js';
import ResendVerificationButton from '../../auth/ResendVerificationButton.jsx';
import { isCodeExecutionDisabled } from '../../../config/hosting.js';
import { useAuth } from '../../auth/useAuth.js';
import { LANGUAGE_LABELS } from '../../challenges/constants.js';
import { PER_DAY, PER_MINUTE, SOURCE_MESSAGES, sourceProblem } from '../constants.js';
import { draftStore } from '../draftStore.js';
import { sendDraft } from '../sendDraft.js';
import CodeEditor from './CodeEditor.jsx';
import Form from '../../../components/Form.jsx';

/** Failures after which nobody knows whether the code was stored. */
const UNCONFIRMED = new Set(['NETWORK_ERROR', 'INTERNAL', 'HTTP_ERROR', 'SERVICE_UNAVAILABLE']);

function Failure({ error, onReload }) {
  if (error.code === 'CHALLENGE_UPDATED') {
    return (
      <Alert tone="warning" title="This challenge has been updated">
        <p>
          Version {error.details?.currentVersion} is now current. Your code wasn’t submitted and is
          still here: read the new version, then submit again.
        </p>
        <Button variant="secondary" className="mt-2" onClick={onReload}>
          Show the new version
        </Button>
      </Alert>
    );
  }
  if (error.code === 'GONE') {
    return (
      <Alert tone="warning" title="This challenge has been archived">
        It no longer takes submissions. Your code wasn’t submitted.
      </Alert>
    );
  }
  if (error.code === 'RATE_LIMITED') {
    return (
      <Alert tone="error" title="Submission limit reached">
        You can submit {PER_MINUTE} times a minute and {PER_DAY} times a day. Your code is still
        here: wait, then submit it again.
      </Alert>
    );
  }
  if (UNCONFIRMED.has(error.code)) {
    return (
      <Alert tone="error" title="We couldn’t confirm your submission">
        {errorMessage(error)} Your code is still here. Submitting it again won’t store it twice.
      </Alert>
    );
  }
  return (
    <Alert tone="error" title="Your code wasn’t submitted">
      {errorMessage(error)}
    </Alert>
  );
}

function SubmitForm({ userId, challenge, onReload }) {
  const [draft, setDraft] = useState(() => draftStore.get(userId, challenge.slug));
  const [accepted, setAccepted] = useState(null);
  const [submit, { submitting, error }] = useSubmit(sendDraft);
  const update = (changes) => setDraft(draftStore.save(userId, challenge.slug, changes));

  const language = challenge.languages.includes(draft.language)
    ? draft.language
    : challenge.languages[0];
  const problem = sourceProblem(draft.code);
  const fields = fieldErrors(error);

  // The button is disabled while sending, which drops keyboard focus. Put it on the
  // confirmation, or back on the button after a failure; never take it from somewhere
  // the student has since moved to.
  const formRef = useRef(null);
  const confirmation = useRef(null);
  const pressed = useRef(null);
  useEffect(() => {
    if (submitting || !pressed.current) return;
    const button = pressed.current;
    pressed.current = null;
    const active = document.activeElement;
    if (active !== document.body && active !== button) return;
    if (accepted) confirmation.current?.focus();
    else button.focus();
  }, [submitting, accepted]);

  async function onSubmit(event) {
    event.preventDefault();
    if (submitting || problem) return;
    setAccepted(null);
    pressed.current = formRef.current.querySelector('button[type="submit"]');
    const res = await submit(userId, {
      challenge: challenge.slug,
      version: challenge.version,
      language,
      sourceCode: draft.code,
    });
    if (res.ok) setAccepted(res.result);
  }

  return (
    <Form ref={formRef} onSubmit={onSubmit} className="space-y-4">
      <Select
        id="submission-language"
        label="Language"
        value={language}
        onChange={(e) => update({ language: e.target.value })}
        disabled={submitting}
        error={fields.language}
        options={challenge.languages.map((l) => ({ value: l, label: LANGUAGE_LABELS[l] ?? l }))}
        className="max-w-xs"
      />
      <CodeEditor
        id="submission-code"
        label="Source code"
        value={draft.code}
        onChange={(code) => update({ code })}
        readOnly={submitting}
        error={SOURCE_MESSAGES[problem] ?? fields.sourceCode}
      />
      {error && !fields.sourceCode && !fields.language && (
        <Failure error={error} onReload={onReload} />
      )}
      {accepted && (
        <div ref={confirmation} tabIndex={-1} className="rounded-md">
          <Alert tone="success" title="Submission saved">
            It is waiting to be evaluated.{' '}
            <Link to={`/submissions/${accepted.id}`} className="text-accent hover:underline">
              View your submission
            </Link>
          </Alert>
        </div>
      )}
      <Button type="submit" loading={submitting} disabled={Boolean(problem)}>
        Submit version {challenge.version}
      </Button>
    </Form>
  );
}

/** The part of a challenge page where a student submits a solution. */
export default function SubmitPanel({ challenge, onReload }) {
  const { user } = useAuth();
  if (user.role !== 'STUDENT') return null;
  const disabled = isCodeExecutionDisabled();
  return (
    <Section
      title="Your solution"
      description={
        disabled
          ? undefined
          : 'Your submission is saved and queued, then compiled with GNU g++ (C++17) and run against the tests.'
      }
    >
      <div className="space-y-4">
        {disabled ? (
          <Alert tone="info" title="Code execution is turned off in this hosted demo">
            Running student code needs an isolated sandbox that this demo site doesn’t have, so
            solutions can’t be submitted here. Grading runs only in the local development setup.
          </Alert>
        ) : user.emailVerified ? (
          // A new version starts the form afresh; the code is kept.
          <SubmitForm
            key={challenge.version}
            userId={user.id}
            challenge={challenge}
            onReload={onReload}
          />
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted">Verify your email address to submit a solution.</p>
            <ResendVerificationButton />
          </div>
        )}
        <p>
          <Link
            to={`/submissions?challenge=${challenge.slug}`}
            className="text-sm text-accent hover:underline"
          >
            Your submissions for this challenge
          </Link>
        </p>
      </div>
    </Section>
  );
}
