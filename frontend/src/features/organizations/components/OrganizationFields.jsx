import TextArea from '../../../components/TextArea.jsx';
import TextField from '../../../components/TextField.jsx';
import { ORG_LIMITS } from '../validation.js';

/**
 * The organization form fields, used by creation and editing. `identity` false leaves
 * out the name and website (locked after approval).
 */
export default function OrganizationFields({ draft, set, errors, identity = true }) {
  return (
    <>
      {identity && (
        <>
          <TextField
            id="org-name"
            label="Organization name"
            autoComplete="organization"
            value={draft.name}
            onChange={set('name')}
            error={errors.name}
          />
          <TextField
            id="org-website"
            label="Website (optional)"
            hint="An https:// address on a public domain."
            inputMode="url"
            autoComplete="url"
            value={draft.website}
            onChange={set('website')}
            error={errors.website}
          />
        </>
      )}
      <TextArea
        id="org-description"
        label="Description (optional)"
        maxLength={ORG_LIMITS.DESCRIPTION_MAX}
        value={draft.description}
        onChange={set('description')}
        error={errors.description}
      />
    </>
  );
}
