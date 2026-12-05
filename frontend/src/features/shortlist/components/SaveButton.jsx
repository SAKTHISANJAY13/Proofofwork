import { useState } from 'react';
import { Bookmark, BookmarkCheck } from 'lucide-react';
import Button from '../../../components/Button.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { useOrganization } from '../../organizations/useOrganization.js';
import { shortlistApi } from '../api.js';
import { removalQuestion } from '../removalQuestion.js';

/** Save a candidate to the organization's shortlist, or take them off it. */
export default function SaveButton({
  studentId,
  name,
  saved,
  onChange,
  hasDraft = false,
  className = '',
}) {
  const { membership } = useOrganization();
  const orgId = membership.organization.id;
  const [done, setDone] = useState('');
  const [toggle, { submitting, error }] = useSubmit((remove) =>
    remove ? shortlistApi.remove(orgId, studentId) : shortlistApi.save(orgId, studentId),
  );

  async function onClick() {
    if (saved && !window.confirm(removalQuestion(name, hasDraft))) return;
    setDone('');
    const res = await toggle(saved);
    if (!res.ok) return;
    setDone(saved ? 'Removed from the shortlist.' : 'Saved to the shortlist.');
    onChange(!saved);
  }

  const Icon = saved ? BookmarkCheck : Bookmark;
  return (
    <div className={className}>
      <Button
        variant="secondary"
        loading={submitting}
        onClick={onClick}
        aria-label={saved ? `Remove ${name} from the shortlist` : `Save ${name} to the shortlist`}
      >
        <Icon className="size-4" aria-hidden="true" />
        {saved ? 'Saved · Remove' : 'Save to shortlist'}
      </Button>
      <span role="status" className="sr-only">
        {done}
      </span>
      {error && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}
