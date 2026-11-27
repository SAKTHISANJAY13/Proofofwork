import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';

/**
 * Read the single-use token from the URL fragment (#token=…) once, then remove the
 * fragment from the address bar so the token isn't left in history or shared by
 * copy-paste. Fragments are never sent to servers, which is why email links use them.
 */
export function useHashToken() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token'));

  useEffect(() => {
    if (location.hash) {
      navigate(
        { pathname: location.pathname, search: location.search, hash: '' },
        { replace: true, state: location.state },
      );
    }
  }, [location, navigate]);

  return token;
}
