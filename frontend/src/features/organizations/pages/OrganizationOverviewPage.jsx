import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import { isEmailUnavailable } from '../../../services/emailDelivery.js';
import ResendVerificationButton from '../../auth/ResendVerificationButton.jsx';
import { useAuth } from '../../auth/useAuth.js';
import CreateOrganizationForm from '../components/CreateOrganizationForm.jsx';
import StatusNotice from '../components/StatusNotice.jsx';
import { useOrganization } from '../useOrganization.js';

function VerifyFirst() {
  const { refreshUser } = useAuth();
  return (
    <Section
      title="Verify your email first"
      description="Creating or joining an organization needs a verified email address."
    >
      <div className="flex flex-wrap items-center gap-3">
        <ResendVerificationButton />
        <Button variant="ghost" onClick={refreshUser}>
          I've verified my email
        </Button>
      </div>
    </Section>
  );
}

/** /employer: create an organization, or see where yours stands. */
export default function OrganizationOverviewPage() {
  const { user } = useAuth();
  const { membership, setMembership, reload, lostAccess } = useOrganization();
  const { state } = useLocation();
  const [submitted, setSubmitted] = useState(false);

  const changed = (next) => {
    setSubmitted(true);
    setMembership(next);
  };

  if (!membership) {
    return (
      <>
        {state?.left && (
          <Alert tone="success" title="You've left the organization">
            You no longer have access to it.
          </Alert>
        )}
        {(state?.noOrganization || lostAccess) && !state?.left && (
          <Alert tone="warning" title="You don't belong to an organization">
            You may have been removed from it.
          </Alert>
        )}
        {user.emailVerified ? (
          <CreateOrganizationForm onCreated={changed} onAlreadyMember={reload} />
        ) : (
          <VerifyFirst />
        )}
        <p className="text-sm text-muted">
          Joining a colleague's organization? Don't create one: open the invitation link they
          emailed you.
        </p>
      </>
    );
  }

  const active = membership.organization.status === 'ACTIVE';
  return (
    <>
      {submitted && membership.organization.status === 'PENDING' && (
        <Alert tone="success" title="Sent for review">
          {isEmailUnavailable()
            ? 'Email delivery is unavailable, so check this page for the decision.'
            : "We'll email the owners when a decision has been made."}
        </Alert>
      )}
      <StatusNotice membership={membership} onChanged={changed} onReload={reload} />
      {active && (
        <Section title="Your organization is approved">
          <p className="text-sm text-muted">
            {membership.role === 'OWNER'
              ? 'Invite your team from the Members page.'
              : 'An owner manages the members and details.'}{' '}
            <Link to="/employer/candidates" className="text-accent hover:underline">
              Find candidates by their evidence
            </Link>
          </p>
        </Section>
      )}
    </>
  );
}
