import Alert from '../../../components/Alert.jsx';
import Section from '../../../components/Section.jsx';
import Switch from '../../../components/Switch.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import ResendVerificationButton from '../../auth/ResendVerificationButton.jsx';
import { studentsApi } from '../api.js';
import PublicLinkPanel from './PublicLinkPanel.jsx';

export default function VisibilitySection({ profile, onUpdated, onReload, onDirtyChange }) {
  const [setDiscoverable, { submitting, error }] = useSubmit(studentsApi.setDiscoverable);
  const { discoverable, publicLink } = profile.visibility;
  const verified = profile.emailVerified;

  async function toggle(next) {
    const res = await setDiscoverable(next);
    if (res.ok) onUpdated(res.result);
    else onReload();
  }

  return (
    <div id="visibility" className="scroll-mt-4">
      <Section title="Visibility" description="Your profile is private until you choose otherwise.">
        <div className="space-y-6">
          {!verified && (
            <Alert tone="warning" title="Verify your email to share your profile">
              <p>You can turn sharing off at any time, but turning it on needs a verified email.</p>
              <div className="mt-2">
                <ResendVerificationButton />
              </div>
            </Alert>
          )}

          <div className="space-y-2">
            <Switch
              id="discoverable"
              label="Let verified employers discover me"
              description="While this is on, approved organizations can see your name, headline, bio, location, education and links, your claimed and assessed skills with how many challenges were assessed and passed, and the title, difficulty, version and date of those you passed. Never your email, code, submissions, or which challenges you didn't pass."
              checked={discoverable}
              onChange={toggle}
              busy={submitting}
              disabled={!verified && !discoverable}
            />
            {error && <Alert tone="error">{errorMessage(error)}</Alert>}
          </div>

          <div className="border-t border-line pt-6">
            <PublicLinkPanel
              link={publicLink}
              verified={verified}
              onChanged={onReload}
              onDirtyChange={onDirtyChange}
            />
          </div>
        </div>
      </Section>
    </div>
  );
}
