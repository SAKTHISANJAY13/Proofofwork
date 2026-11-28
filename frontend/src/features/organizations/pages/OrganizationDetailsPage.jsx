import { useCallback, useState } from 'react';
import Detail from '../../../components/Detail.jsx';
import EditableSection from '../../../components/EditableSection.jsx';
import ExternalLink from '../../../components/ExternalLink.jsx';
import Section from '../../../components/Section.jsx';
import { useUnsavedChanges } from '../../../hooks/useUnsavedChanges.js';
import { formatDate } from '../../../utils/formatDate.js';
import { organizationsApi } from '../api.js';
import LeaveOrganization from '../components/LeaveOrganization.jsx';
import OrganizationFields from '../components/OrganizationFields.jsx';
import StatusNotice from '../components/StatusNotice.jsx';
import { permissionsFor } from '../roles.js';
import { useOrganization } from '../useOrganization.js';
import { changedFields, validateOrganization } from '../validation.js';

const TITLE = 'Organization details';

function editHint(can, status) {
  if (!can.owner) return 'Only owners can edit these details.';
  if (status === 'SUSPENDED') return "A suspended organization can't be edited.";
  if (!can.editNameAndWebsite) {
    return 'The name and website are locked after approval. You can change the description.';
  }
  return undefined;
}

function SavedDetails({ organization }) {
  return (
    <dl className="grid gap-4 sm:grid-cols-2">
      <Detail label="Name">{organization.name}</Detail>
      <Detail label="Website">
        {organization.website && <ExternalLink href={organization.website} />}
      </Detail>
      <div className="sm:col-span-2">
        <Detail label="Description">
          {organization.description && (
            <span className="whitespace-pre-line">{organization.description}</span>
          )}
        </Detail>
      </div>
      <Detail label="Created">{formatDate(organization.createdAt)}</Detail>
    </dl>
  );
}

/** /employer/organization: details (editable by owners, within the status) and leaving. */
export default function OrganizationDetailsPage() {
  const { membership, setMembership, reload } = useOrganization();
  const { organization } = membership;
  const can = permissionsFor(membership);

  const [warning, setWarning] = useState(null);
  const onDirtyChange = useCallback((_id, message) => setWarning(message), []);
  useUnsavedChanges(warning);

  const allowed = [
    ...(can.editNameAndWebsite ? ['name', 'website'] : []),
    ...(can.editDescription ? ['description'] : []),
  ];

  async function save(changes) {
    try {
      setMembership(await organizationsApi.update(organization.id, changes));
    } catch (error) {
      reload(); // the status or your role may have changed since the page loaded
      throw error;
    }
  }

  return (
    <>
      <StatusNotice membership={membership} onChanged={setMembership} onReload={reload} />

      {can.editDescription ? (
        <EditableSection
          id="organization"
          title={TITLE}
          description={editHint(can, organization.status)}
          createDraft={() => ({
            name: organization.name,
            website: organization.website ?? '',
            description: organization.description ?? '',
          })}
          validate={(draft) =>
            validateOrganization(Object.fromEntries(allowed.map((f) => [f, draft[f]])))
          }
          toPayload={(draft, baseline) => changedFields(draft, baseline, allowed)}
          onSave={save}
          onDirtyChange={onDirtyChange}
          renderForm={(draft, set, errors) => (
            <OrganizationFields
              draft={draft}
              set={set}
              errors={errors}
              identity={can.editNameAndWebsite}
            />
          )}
        >
          <SavedDetails organization={organization} />
        </EditableSection>
      ) : (
        <Section title={TITLE} description={editHint(can, organization.status)}>
          <SavedDetails organization={organization} />
        </Section>
      )}

      <LeaveOrganization
        key={`${organization.id}:${membership.role}`}
        membership={membership}
        onReload={reload}
      />
    </>
  );
}
