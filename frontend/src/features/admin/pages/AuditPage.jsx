import { useSearchParams } from 'react-router';
import Select from '../../../components/Select.jsx';
import { adminApi } from '../api.js';
import AuditEntry from '../components/AuditEntry.jsx';
import PageHeader from '../components/PageHeader.jsx';
import PagedList from '../components/PagedList.jsx';
import { AUDIT_LABELS, TARGET_LABELS, options } from '../labels.js';

const ACTION_OPTIONS = options(AUDIT_LABELS, 'Every action');
const TARGET_OPTIONS = options(TARGET_LABELS, 'Everything');

const row = (entry) => <AuditEntry key={entry.id} entry={entry} />;

/** /admin/audit: read only. */
export default function AuditPage() {
  const [params, setParams] = useSearchParams();
  const pick = (name, labels) => (params.get(name) in labels ? params.get(name) : '');
  const action = pick('action', AUDIT_LABELS);
  const targetType = pick('targetType', TARGET_LABELS);
  const set = (next) =>
    setParams(
      Object.fromEntries(Object.entries({ action, targetType, ...next }).filter(([, v]) => v)),
      { replace: true },
    );

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Audit log">
        Actions that took effect, newest first. Refused and failed attempts aren’t recorded. Entries
        can’t be changed here.
      </PageHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          id="audit-action"
          label="Action"
          options={ACTION_OPTIONS}
          value={action}
          onChange={(event) => set({ action: event.target.value })}
        />
        <Select
          id="audit-target"
          label="About"
          options={TARGET_OPTIONS}
          value={targetType}
          onChange={(event) => set({ targetType: event.target.value })}
        />
      </div>
      <PagedList
        key={`${action}|${targetType}`}
        list={adminApi.auditLog}
        params={{ action, targetType }}
        label="the audit log"
        empty="No entries match."
      >
        {row}
      </PagedList>
    </div>
  );
}
