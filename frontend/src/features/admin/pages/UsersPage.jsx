import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Select from '../../../components/Select.jsx';
import { adminApi } from '../api.js';
import PageHeader from '../components/PageHeader.jsx';
import PagedList from '../components/PagedList.jsx';
import SearchForm from '../components/SearchForm.jsx';
import { ROLE_LABELS, USER_STATUS_LABELS, options } from '../labels.js';
import { ADMIN_LIMITS } from '../limits.js';

const ROLE_OPTIONS = options(ROLE_LABELS, 'Every role');
const STATUS_OPTIONS = options(USER_STATUS_LABELS, 'Any status');

const row = (user) => (
  <li key={user.id}>
    <Link
      to={`/admin/users/${user.id}`}
      className="-mx-5 flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm hover:bg-elevated"
    >
      <span className="min-w-0">
        <span className="block font-medium break-words">{user.fullName}</span>
        <span className="block text-xs break-all text-muted">{user.email}</span>
      </span>
      <span className="text-xs text-muted">
        {ROLE_LABELS[user.role]} ·{' '}
        <span className={user.status === 'SUSPENDED' ? 'text-warning' : undefined}>
          {USER_STATUS_LABELS[user.status]}
        </span>
        {!user.emailVerified && ' · Email not verified'}
      </span>
    </Link>
  </li>
);

/**
 * /admin/users. Role and status are kept in the URL; the search text is not, so a
 * name or address never lands in the browser's history.
 */
export default function UsersPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const pick = (name, labels) => (params.get(name) in labels ? params.get(name) : '');
  const role = pick('role', ROLE_LABELS);
  const status = pick('status', USER_STATUS_LABELS);

  function set(name, value) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(name, value);
        else next.delete(name);
        return next;
      },
      { replace: true },
    );
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader title="Users">Newest accounts come first.</PageHeader>
      <SearchForm
        id="user-search"
        label="Name or email"
        maxLength={ADMIN_LIMITS.SEARCH_MAX}
        onSearch={setQ}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          id="user-role"
          label="Role"
          options={ROLE_OPTIONS}
          value={role}
          onChange={(event) => set('role', event.target.value)}
        />
        <Select
          id="user-status"
          label="Status"
          options={STATUS_OPTIONS}
          value={status}
          onChange={(event) => set('status', event.target.value)}
        />
      </div>
      <PagedList
        key={`${q}|${role}|${status}`}
        list={adminApi.users}
        params={{ q, role, status }}
        label="accounts"
        empty="No accounts match."
      >
        {row}
      </PagedList>
    </div>
  );
}
