import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Take the secret from the URL fragment (/p#<token>) into memory and immediately
 * remove it (and any query string) from the address bar. It is never written to
 * storage or to history state. Reloading therefore needs the original link again.
 *
 * @returns {{ token: string|null, present: boolean }} present: a fragment was given
 */
export function useLinkToken() {
  const location = useLocation();
  const navigate = useNavigate();
  const incoming = location.hash.slice(1);
  const [fragment, setFragment] = useState(incoming);
  // A different link opened while this page is already showing.
  if (incoming && incoming !== fragment) setFragment(incoming);

  useEffect(() => {
    if (location.hash || location.search) {
      navigate({ pathname: location.pathname }, { replace: true, state: null });
    }
  }, [location, navigate]);

  return {
    token: TOKEN_PATTERN.test(fragment) ? fragment : null,
    present: fragment !== '',
  };
}
