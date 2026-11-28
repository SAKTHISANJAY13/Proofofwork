import Detail from '../../../components/Detail.jsx';
import EditableSection from '../../../components/EditableSection.jsx';
import TextArea from '../../../components/TextArea.jsx';
import TextField from '../../../components/TextField.jsx';
import { LIMITS, basicPayload, validateBasic } from '../validation.js';

export default function BasicInfoSection({ profile, onSave, onDirtyChange }) {
  return (
    <EditableSection
      id="basic"
      title="Basic info"
      createDraft={() => ({
        fullName: profile.fullName,
        headline: profile.headline ?? '',
        bio: profile.bio ?? '',
        location: profile.location ?? '',
      })}
      validate={validateBasic}
      toPayload={basicPayload}
      onSave={onSave}
      onDirtyChange={onDirtyChange}
      renderForm={(draft, set, errors) => (
        <>
          <TextField
            id="fullName"
            label="Full name"
            autoComplete="name"
            value={draft.fullName}
            onChange={set('fullName')}
            error={errors.fullName}
          />
          <TextField
            id="headline"
            label="Headline (optional)"
            hint={`Up to ${LIMITS.headline} characters, e.g. “Computer science student who likes graph problems”.`}
            value={draft.headline}
            onChange={set('headline')}
            error={errors.headline}
          />
          <TextArea
            id="bio"
            label="Bio (optional)"
            maxLength={LIMITS.bio}
            value={draft.bio}
            onChange={set('bio')}
            error={errors.bio}
          />
          <TextField
            id="location"
            label="Location (optional)"
            hint="City and/or country only. Shown wherever your profile is visible."
            autoComplete="off"
            value={draft.location}
            onChange={set('location')}
            error={errors.location}
          />
        </>
      )}
    >
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Full name">{profile.fullName}</Detail>
        <Detail label="Location">{profile.location}</Detail>
        <Detail label="Headline">{profile.headline}</Detail>
        <div className="sm:col-span-2">
          <Detail label="Bio">
            {profile.bio && <span className="whitespace-pre-line">{profile.bio}</span>}
          </Detail>
        </div>
      </dl>
    </EditableSection>
  );
}
