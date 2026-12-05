import { useCallback, useEffect, useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Section from '../../../components/Section.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { isEmailUnavailable } from '../../../services/emailDelivery.js';
import { errorMessage } from '../../../services/errors.js';
import { formatDate } from '../../../utils/formatDate.js';
import { organizationsApi } from '../api.js';
import { inviteErrorMessage } from '../errors.js';
import { ROLE_LABELS } from '../roles.js';
import InviteForm from './InviteForm.jsx';

/** What to say once the server has stored an invitation. */
const sentNotice = (email, text) =>
  isEmailUnavailable()
    ? {
        tone: 'warning',
        text: `The invitation to ${email} was saved, but email delivery is unavailable, so nothing has been sent.`,
      }
    : { tone: 'success', text };

/**
 * Owners only: send, resend and cancel invitations. `refreshKey` changes when members
 * change, because removing or demoting someone cancels the invitations they sent.
 */
export default function InvitationsSection({ orgId, can, suspended, refreshKey, onAccessChanged }) {
  const load = useCallback((options) => organizationsApi.listInvites(orgId, options), [orgId]);
  const { data: invites, error, loading, reload } = useResource(load);
  useEffect(() => {
    if (refreshKey > 0) reload();
  }, [refreshKey, reload]);

  const [draft, setDraft] = useState({ email: '', role: 'RECRUITER' });
  useUnsavedChanges(
    can.invite && draft.email.trim()
      ? "You haven't sent your invitation yet. Leave without sending it?"
      : null,
  );

  const [notice, setNotice] = useState(null); // { tone, text }
  const [busy, setBusy] = useState(null); // "inviteId:action"

  /** After a refusal the lists, the role or the status may be out of date. */
  function refreshAfter(failure) {
    reload();
    if (['FORBIDDEN', 'ORG_NOT_ACTIVE', 'NOT_FOUND'].includes(failure.code)) onAccessChanged();
  }

  async function revoke(invite) {
    if (!window.confirm(`Cancel the invitation to ${invite.email}? Its link will stop working.`)) {
      return;
    }
    setBusy(`${invite.id}:revoke`);
    setNotice(null);
    try {
      await organizationsApi.revokeInvite(orgId, invite.id);
      setNotice({ tone: 'success', text: `The invitation to ${invite.email} was cancelled.` });
      reload();
    } catch (failure) {
      setNotice({
        tone: 'error',
        text:
          failure.code === 'NOT_FOUND'
            ? 'That invitation is no longer pending.'
            : errorMessage(failure),
      });
      refreshAfter(failure);
    } finally {
      setBusy(null);
    }
  }

  /**
   * There is one pending invitation per address, so resending cancels it and creates
   * a new one with a new link.
   */
  async function resend(invite) {
    if (
      !window.confirm(
        `Send a new invitation to ${invite.email}? The earlier link will stop working.`,
      )
    ) {
      return;
    }
    setBusy(`${invite.id}:resend`);
    setNotice(null);
    let cancelled = false;
    try {
      await organizationsApi.revokeInvite(orgId, invite.id);
      cancelled = true;
      await organizationsApi.createInvite(orgId, { email: invite.email, role: invite.role });
      setNotice(sentNotice(invite.email, `A new invitation was sent to ${invite.email}.`));
      reload();
    } catch (failure) {
      if (cancelled) {
        // Put the address back in the form so it can be sent again in one step.
        setDraft({ email: invite.email, role: invite.role });
        setNotice({
          tone: 'error',
          text: `The earlier invitation was cancelled, but a new one wasn't sent. ${inviteErrorMessage(failure)}`,
        });
      } else {
        setNotice({
          tone: 'error',
          text:
            failure.code === 'NOT_FOUND'
              ? 'That invitation is no longer pending.'
              : errorMessage(failure),
        });
      }
      refreshAfter(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Section title="Invitations" description="Invitation links work once and expire after 7 days.">
      <div className="space-y-5">
        {can.invite ? (
          <InviteForm
            orgId={orgId}
            draft={draft}
            onDraftChange={setDraft}
            onSent={(invite) => {
              setNotice(
                sentNotice(
                  invite.email,
                  `Invitation sent to ${invite.email}. The link works for 7 days.`,
                ),
              );
              reload();
            }}
            onFailed={(failure) => {
              setNotice(null);
              refreshAfter(failure);
            }}
          />
        ) : (
          <p className="text-sm text-muted">
            {suspended
              ? "New invitations can't be sent while the organization is suspended."
              : 'New invitations can be sent once the organization is approved.'}
          </p>
        )}

        {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

        <div>
          <h3 className="mb-2 text-sm font-medium">Pending invitations</h3>
          {!invites && loading && <Spinner label="Loading invitations…" />}
          {!invites && error && (
            <ErrorState title="Couldn't load invitations" error={error} onRetry={reload} />
          )}
          {invites && error && (
            <Alert tone="warning" title="Showing the last loaded invitations" className="mb-3">
              {errorMessage(error)}
            </Alert>
          )}
          {invites?.length === 0 && <p className="text-sm text-muted">No pending invitations.</p>}
          {invites?.length > 0 && (
            <ul className="divide-y divide-line" aria-label="Pending invitations">
              {invites.map((invite) => (
                <li
                  key={invite.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm break-all">{invite.email}</p>
                    <p className="mt-1 text-xs text-muted">
                      {ROLE_LABELS[invite.role] ?? invite.role} · Expires{' '}
                      {formatDate(invite.expiresAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {can.invite && (
                      <Button
                        variant="secondary"
                        className="px-3 py-1.5"
                        loading={busy === `${invite.id}:resend`}
                        disabled={Boolean(busy)}
                        aria-label={`Resend the invitation to ${invite.email}`}
                        onClick={() => resend(invite)}
                      >
                        Resend
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      className="px-3 py-1.5 text-danger"
                      loading={busy === `${invite.id}:revoke`}
                      disabled={Boolean(busy)}
                      aria-label={`Cancel the invitation to ${invite.email}`}
                      onClick={() => revoke(invite)}
                    >
                      Cancel
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  );
}
