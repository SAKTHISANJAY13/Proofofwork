import Detail from '../../../components/Detail.jsx';
import EditableSection from '../../../components/EditableSection.jsx';
import Select from '../../../components/Select.jsx';
import TextField from '../../../components/TextField.jsx';
import { YEAR_MIN, educationPayload, validateEducation, yearMax } from '../validation.js';

function yearOptions() {
  const years = [];
  for (let y = yearMax(); y >= YEAR_MIN; y -= 1) years.push({ value: String(y), label: String(y) });
  return [{ value: '', label: 'Not set' }, ...years];
}

export default function EducationSection({ profile, onSave, onDirtyChange }) {
  const e = profile.education;
  return (
    <EditableSection
      id="education"
      title="Education"
      description="Your current or most recent degree."
      errorPrefix="education"
      createDraft={() => ({
        institution: e?.institution ?? '',
        degree: e?.degree ?? '',
        fieldOfStudy: e?.fieldOfStudy ?? '',
        graduationYear: e?.graduationYear ? String(e.graduationYear) : '',
      })}
      validate={validateEducation}
      toPayload={educationPayload}
      onSave={onSave}
      onDirtyChange={onDirtyChange}
      renderForm={(draft, set, errors) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <TextField
              id="institution"
              label="College or university"
              value={draft.institution}
              onChange={set('institution')}
              error={errors.institution}
            />
          </div>
          <TextField
            id="degree"
            label="Degree"
            hint="e.g. B.E., B.Tech, BSc"
            value={draft.degree}
            onChange={set('degree')}
            error={errors.degree}
          />
          <TextField
            id="fieldOfStudy"
            label="Field of study / department"
            value={draft.fieldOfStudy}
            onChange={set('fieldOfStudy')}
            error={errors.fieldOfStudy}
          />
          <Select
            id="graduationYear"
            label="Graduation year"
            options={yearOptions()}
            value={draft.graduationYear}
            onChange={set('graduationYear')}
            error={errors.graduationYear}
          />
        </div>
      )}
    >
      {e ? (
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="College or university">{e.institution}</Detail>
          <Detail label="Degree">{e.degree}</Detail>
          <Detail label="Field of study / department">{e.fieldOfStudy}</Detail>
          <Detail label="Graduation year">{e.graduationYear}</Detail>
        </dl>
      ) : (
        <p className="text-sm text-muted">No education added yet.</p>
      )}
    </EditableSection>
  );
}
