import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import Alert from '../../../../components/Alert.jsx';
import Button from '../../../../components/Button.jsx';
import Section from '../../../../components/Section.jsx';
import TextArea from '../../../../components/TextArea.jsx';
import { useUnsavedChanges } from '../../../../hooks/useUnsavedChanges.js';
import { formatDate } from '../../../../utils/formatDate.js';
import { evidenceAdminApi } from '../../evidenceApi.js';
import { adminChallengesApi as api } from '../api.js';
import { LIMITS } from '../rules.js';
import { linkButton, refusalNotice } from './shared.js';

/** The archive confirmation, with a warning if evidence would be affected. */
async function archiveQuestion(id, title) {
  const question = `Archive ${title}? Students can no longer open it. This can't be undone.`;
  try {
    const { skills, requiredAvailable } = await evidenceAdminApi.archiveImpact(id);
    return skills.length
      ? `${question}\n\nWarning: ${skills.join(', ')} would have fewer than ${requiredAvailable} available challenges, so no student could show Demonstrated for ${skills.length === 1 ? 'it' : 'them'}.`
      : question;
  } catch {
    return `${question}\n\nCouldn't check whether any skill would be left with too few challenges.`;
  }
}

/**
 * What can happen to the challenge now: publish, new version, discard, archive,
 * delete. The server decides; this offers what its state allows.
 *
 * @param {object} props
 * @param {(next: object) => void} props.onChanged the challenge after the change
 * @param {() => void} props.onOutOfDate reload: what is shown is no longer current
 * @param {() => void} props.onDeleted
 */
export default function LifecyclePanel({ challenge, onChanged, onOutOfDate, onDeleted }) {
  const { id, title, status, revision, draft, publishIssues, currentVersion } = challenge;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(null);
  const [notice, setNotice] = useState(null);
  const ready = draft && publishIssues.length === 0;

  // A busy button is disabled, which drops keyboard focus. Give it back once the button
  // is enabled again, unless the person has moved on.
  const [returnTo, setReturnTo] = useState(null);
  useEffect(() => {
    if (busy || !returnTo?.isConnected) return;
    if (document.activeElement === document.body) returnTo.focus();
  }, [busy, returnTo]);

  useUnsavedChanges(
    draft && note.trim() ? "You've typed a change note but not published. Leave anyway?" : null,
  );

  /** Confirm, run, and show the outcome. */
  async function act(key, question, action, done) {
    const pressed = document.activeElement;
    setBusy(key);
    setNotice(null);
    try {
      // A question that has to be looked up arrives as a function.
      const asked = typeof question === 'function' ? await question() : question;
      if (asked && !window.confirm(asked)) return;
      done(await action());
    } catch (error) {
      setNotice(refusalNotice(error));
      if (['STALE_REVISION', 'CONFLICT', 'NOT_PUBLISHABLE', 'NOT_FOUND'].includes(error.code)) {
        onOutOfDate();
      }
    } finally {
      setBusy(null);
      setReturnTo(pressed);
    }
  }

  const changed = (message) => (next) => {
    setNote('');
    setNotice({ tone: 'success', text: message });
    onChanged(next);
  };
  const button = (key, label, onClick, props) => (
    <Button loading={busy === key} disabled={Boolean(busy)} onClick={onClick} {...props}>
      {label}
    </Button>
  );

  return (
    <Section title="Publishing">
      <div className="space-y-4">
        {notice && (
          <Alert tone={notice.tone} title={notice.title}>
            {notice.text}
          </Alert>
        )}

        {draft && (
          <>
            {publishIssues.length > 0 ? (
              <Alert tone="warning" title={`Before version ${draft.number} can be published`}>
                <ul className="list-disc pl-4">
                  {publishIssues.map((issue) => (
                    <li key={`${issue.path}:${issue.message}`}>{issue.message}</li>
                  ))}
                </ul>
              </Alert>
            ) : (
              <p className="text-sm text-muted">
                Version {draft.number} is ready. Once published it can't be edited. Reference
                solutions aren't run yet, so it will show as not validated.
              </p>
            )}
            {draft.number > 1 && (
              <TextArea
                id="change-note"
                label="What changed (optional)"
                hint="For administrators. Students don't see it."
                maxLength={LIMITS.CHANGE_NOTE_MAX}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            )}
            <div className="flex flex-wrap gap-2">
              {button(
                'publish',
                `Publish version ${draft.number}`,
                () =>
                  act(
                    'publish',
                    `Publish version ${draft.number}? Students will see it immediately, and it can't be edited afterwards.`,
                    () => api.publish(id, revision, note.trim()),
                    changed(`Version ${draft.number} is published.`),
                  ),
                { disabled: Boolean(busy) || !ready },
              )}
              <Link to={`/admin/challenges/${id}/edit`} className={linkButton}>
                Edit content
              </Link>
              <Link to={`/admin/challenges/${id}/versions/${draft.number}`} className={linkButton}>
                Preview draft
              </Link>
              {status === 'PUBLISHED' &&
                button(
                  'discard',
                  'Discard draft',
                  () =>
                    act(
                      'discard',
                      `Discard draft version ${draft.number}? Its changes and new test cases are deleted. Version ${currentVersion} stays published.`,
                      () => api.discardDraft(id, revision),
                      changed('The draft was discarded.'),
                    ),
                  { variant: 'secondary' },
                )}
              {status === 'DRAFT' &&
                button(
                  'delete',
                  'Delete challenge',
                  () =>
                    act(
                      'delete',
                      `Delete ${title} permanently? This can't be undone.`,
                      () => api.remove(id, revision),
                      onDeleted,
                    ),
                  { variant: 'danger' },
                )}
            </div>
          </>
        )}

        {!draft && status === 'PUBLISHED' && (
          <>
            <p className="text-sm text-muted">
              Version {currentVersion} is what students see. To change anything, start a new
              version.
            </p>
            <div className="flex flex-wrap gap-2">
              {button('start', 'Start a new version', () =>
                act(
                  'start',
                  null,
                  () => api.startDraft(id, revision),
                  changed('A new draft was started.'),
                ),
              )}
              <Link to={`/challenges/${challenge.slug}`} className={linkButton}>
                View the student page
              </Link>
              {button(
                'archive',
                'Archive',
                () =>
                  act(
                    'archive',
                    () => archiveQuestion(id, title),
                    () => api.archive(id, revision),
                    changed('The challenge is archived.'),
                  ),
                { variant: 'danger' },
              )}
            </div>
          </>
        )}

        {status === 'ARCHIVED' && (
          <p className="text-sm text-muted">
            Archived on {formatDate(challenge.archivedAt)}. Students can't open it and it can't be
            changed. Every version is kept.
          </p>
        )}
      </div>
    </Section>
  );
}
