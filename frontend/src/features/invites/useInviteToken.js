import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { INVITE_TOKEN_PATTERN, pendingInvite } from './pendingInvite.js';

/**
 * Take the token from the link (/invite#token=…) into memory and immediately remove
 * it from the address bar. Without a fragment, the one already in memory is used.
 *
 * @returns {{ token: string|null, malformed: boolean, forget: () => void }}
 */
export function useInviteToken() {
  const location = useLocation();
  const navigate = useNavigate();
  const incoming = new URLSearchParams(location.hash.slice(1)).get('token');
  // What the page is working with: a token, '' for a broken link, or null for none.
  const [value, setValue] = useState(() => pendingInvite.get());

  // A link was opened, possibly while this page was already showing another.
  const next = incoming === null ? null : INVITE_TOKEN_PATTERN.test(incoming) ? incoming : '';
  if (next !== null && next !== value) setValue(next);

  useEffect(() => {
    if (value) pendingInvite.set(value);
    else if (value === '') pendingInvite.clear();
    if (location.hash || location.search) {
      navigate({ pathname: location.pathname }, { replace: true, state: null });
    }
  }, [value, location, navigate]);

  return {
    token: value || null,
    malformed: value === '',
    /** The invitation is finished with (used, or no good). */
    forget: pendingInvite.clear,
  };
}
