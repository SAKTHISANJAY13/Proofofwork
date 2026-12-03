import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import Alert from '../../../components/Alert.jsx';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { errorMessage } from '../../../services/errors.js';
import { useAuth } from '../../auth/useAuth.js';
import SkillsSection from '../../skills/SkillsSection.jsx';
import { studentsApi } from '../api.js';
import BasicInfoSection from '../components/BasicInfoSection.jsx';
import CompletionCard from '../components/CompletionCard.jsx';
import EducationSection from '../components/EducationSection.jsx';
import LinksSection from '../components/LinksSection.jsx';
import ProfileHeader from '../components/ProfileHeader.jsx';
import VisibilitySection from '../components/VisibilitySection.jsx';

function Profile() {
  const { refreshUser } = useAuth();
  const { data: profile, error, loading, reload, setData } = useResource(studentsApi.getProfile);

  // Unsaved work in any section: one navigation guard for the whole page.
  const [unsaved, setUnsaved] = useState({});
  const onDirtyChange = useCallback((id, message) => {
    setUnsaved((current) => {
      if ((current[id] ?? null) === message) return current;
      const next = { ...current };
      if (message) next[id] = message;
      else delete next[id];
      return next;
    });
  }, []);
  const warning = Object.values(unsaved)[0] ?? null;
  useUnsavedChanges(warning);

  const save = useCallback(
    async (changes) => {
      setData(await studentsApi.updateProfile(changes));
      if (changes.fullName) refreshUser(); // the header shows the name
    },
    [setData, refreshUser],
  );

  // The sections appear after loading, too late for the browser to find the anchor.
  const { hash } = useLocation();
  const loaded = Boolean(profile);
  useEffect(() => {
    if (loaded && hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
  }, [loaded, hash]);

  if (!profile) {
    return loading ? (
      <Spinner label="Loading your profile…" />
    ) : (
      <ErrorState title="Couldn't load your profile" error={error} onRetry={reload} />
    );
  }

  const sectionProps = { profile, onSave: save, onDirtyChange };

  return (
    <div className="space-y-6">
      <ProfileHeader profile={profile} />
      {error && (
        <Alert tone="warning" title="Showing the last loaded profile">
          {errorMessage(error)}
        </Alert>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <aside className="lg:order-2 lg:sticky lg:top-4">
          <CompletionCard completion={profile.completion} />
        </aside>
        <div className="min-w-0 space-y-6 lg:order-1">
          {/* Anchors the dashboard links to. */}
          <div id="basic" className="scroll-mt-4">
            <BasicInfoSection {...sectionProps} />
          </div>
          <div id="education" className="scroll-mt-4">
            <EducationSection {...sectionProps} />
          </div>
          <div id="links" className="scroll-mt-4">
            <LinksSection {...sectionProps} />
          </div>
          <div id="skills" className="scroll-mt-4">
            <SkillsSection onClaimsChanged={reload} />
          </div>
          <VisibilitySection
            profile={profile}
            onUpdated={setData}
            onReload={reload}
            onDirtyChange={onDirtyChange}
          />
        </div>
      </div>
    </div>
  );
}

/** Keyed by account, so one student's state is never shown to another. */
export default function StudentProfilePage() {
  const { user } = useAuth();
  return <Profile key={user.id} />;
}
