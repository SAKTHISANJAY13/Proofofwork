import Detail from '../../../components/Detail.jsx';
import EditableSection from '../../../components/EditableSection.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import TextField from '../../../components/TextField.jsx';
import { linksPayload, validateLinks } from '../validation.js';

const FIELDS = [
  { kind: 'github', label: 'GitHub', placeholder: 'https://github.com/your-username' },
  { kind: 'linkedin', label: 'LinkedIn', placeholder: 'https://www.linkedin.com/in/your-name' },
  { kind: 'portfolio', label: 'Portfolio', placeholder: 'https://your-site.dev' },
];

export default function LinksSection({ profile, onSave, onDirtyChange }) {
  return (
    <EditableSection
      id="links"
      title="Links"
      description="Optional. https links only."
      errorPrefix="links"
      createDraft={() =>
        Object.fromEntries(FIELDS.map((f) => [f.kind, profile.links[f.kind] ?? '']))
      }
      validate={validateLinks}
      toPayload={linksPayload}
      onSave={onSave}
      onDirtyChange={onDirtyChange}
      renderForm={(draft, set, errors) =>
        FIELDS.map((f) => (
          <TextField
            key={f.kind}
            id={f.kind}
            label={f.label}
            placeholder={f.placeholder}
            inputMode="url"
            autoComplete="url"
            value={draft[f.kind]}
            onChange={set(f.kind)}
            error={errors[f.kind]}
          />
        ))
      }
    >
      <dl className="grid gap-4 sm:grid-cols-3">
        {FIELDS.map((f) => (
          <Detail key={f.kind} label={f.label}>
            {profile.links[f.kind] && <ExternalLink href={profile.links[f.kind]} />}
          </Detail>
        ))}
      </dl>
    </EditableSection>
  );
}
