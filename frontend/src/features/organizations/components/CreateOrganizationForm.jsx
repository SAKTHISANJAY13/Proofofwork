import { useState } from 'react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import Section from '../../../components/Section.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { fieldErrors } from '../../../services/errors.js';
import { organizationsApi } from '../api.js';
import { submitErrorMessage } from '../errors.js';
import { createPayload, validateOrganization } from '../validation.js';
import OrganizationFields from './OrganizationFields.jsx';
import Form from '../../../components/Form.jsx';

const EMPTY = { name: '', website: '', description: '' };

/** @param {{ onCreated: (membership) => void, onAlreadyMember: () => void }} props */
export default function CreateOrganizationForm({ onCreated, onAlreadyMember }) {
  const [draft, setDraft] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [submit, { submitting, error }] = useSubmit(organizationsApi.create);

  const dirty = Object.values(draft).some((value) => value.trim() !== '');
  useUnsavedChanges(
    dirty ? 'You have an unsent organization form. Leave without sending it?' : null,
  );

  const set = (field) => (event) =>
    setDraft((current) => ({ ...current, [field]: event.target.value }));

  async function onSubmit(event) {
    event.preventDefault();
    const found = validateOrganization(draft);
    setErrors(found);
    if (Object.keys(found).length) return;
    const res = await submit(createPayload(draft));
    if (res.ok) return onCreated(res.result);
    if (res.error.code === 'ALREADY_MEMBER') return onAlreadyMember();
    setErrors(fieldErrors(res.error));
  }

  const showFormError = error && error.code !== 'VALIDATION_ERROR';

  return (
    <Section
      title="Create your organization"
      description="An administrator reviews new organizations before you can invite your team."
    >
      <Form onSubmit={onSubmit} aria-label="Create your organization">
        {showFormError && (
          <Alert tone="error" title="Couldn't create the organization" className="mb-4">
            {submitErrorMessage(error)}
          </Alert>
        )}
        <fieldset disabled={submitting} className="space-y-4">
          <OrganizationFields draft={draft} set={set} errors={errors} />
          <Button type="submit" loading={submitting}>
            Send for review
          </Button>
        </fieldset>
      </Form>
    </Section>
  );
}
