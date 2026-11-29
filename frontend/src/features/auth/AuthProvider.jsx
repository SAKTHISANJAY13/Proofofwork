import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sessionEvents } from '../../services/http.js';
import { draftStore } from '../submissions/draftStore.js';
import { authApi } from './api.js';
import { AuthContext } from './authContext.js';

const CHANNEL = 'proofwork-auth';
/** Sent when someone deliberately left, so other tabs discard what they hold too. */
const SIGNED_OUT = 'signed-out';

/**
 * The single owner of authentication state. Pages call these actions; none of them
 * touch cookies, tokens or the session themselves.
 *
 * status: 'loading' (first /me in flight) | 'authenticated' | 'anonymous'
 * notice: why the user is signed out, or null:
 *   'signed-out' (they chose to) · 'expired' (session ended) · 'deleted' (account deleted)
 *   The layout shows a message for some of these; RequireAuth uses it to pick where
 *   to send the user, so pages and guards always agree.
 *
 * Other tabs are told about sign-in/sign-out over a BroadcastChannel and re-read /me,
 * so every tab shows the same account.
 */
export function AuthProvider({ children }) {
  const [state, setState] = useState({ status: 'loading', user: null, bootError: null });
  const [notice, setNotice] = useState(null);
  const userRef = useRef(null);
  const channelRef = useRef(null);

  const setUser = useCallback((user) => {
    userRef.current = user;
    // Unsubmitted code outlives an expired session, but never passes to someone else.
    if (user) draftStore.retainOnly(user.id);
    setState({ status: user ? 'authenticated' : 'anonymous', user, bootError: null });
  }, []);

  const loadUser = useCallback(async () => {
    try {
      const { user } = await authApi.me();
      setUser(user);
      return user;
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setUser(null);
      } else {
        // API unreachable / server error: keep what we had, surface the problem.
        setState((s) => ({
          ...s,
          status: s.status === 'loading' ? 'anonymous' : s.status,
          bootError: err,
        }));
      }
      return null;
    }
  }, [setUser]);

  const broadcast = useCallback(
    (message = 'changed') => channelRef.current?.postMessage(message),
    [],
  );

  useEffect(() => {
    loadUser();

    const onExpired = () => {
      if (userRef.current) setNotice('expired');
      setUser(null);
    };
    sessionEvents.addEventListener('expired', onExpired);

    if (typeof BroadcastChannel !== 'undefined') {
      channelRef.current = new BroadcastChannel(CHANNEL);
      channelRef.current.onmessage = ({ data }) => {
        if (data === SIGNED_OUT) draftStore.clear();
        loadUser();
      };
    }
    return () => {
      sessionEvents.removeEventListener('expired', onExpired);
      channelRef.current?.close();
      channelRef.current = null;
    };
  }, [loadUser, setUser]);

  const actions = useMemo(
    () => ({
      async login(credentials) {
        const { user } = await authApi.login(credentials);
        setUser(user);
        setNotice(null);
        broadcast();
        return user;
      },
      async logout() {
        try {
          await authApi.logout();
        } finally {
          // Even if the request failed, this tab treats the user as signed out.
          draftStore.clear();
          setUser(null);
          setNotice('signed-out');
          broadcast(SIGNED_OUT);
        }
      },
      async changePassword(body) {
        const { user } = await authApi.changePassword(body);
        setUser(user);
        broadcast(); // other tabs' sessions were revoked; let them notice now
        return user;
      },
      async deleteAccount(password) {
        await authApi.deleteAccount(password);
        draftStore.clear();
        setUser(null);
        setNotice('deleted');
        broadcast(SIGNED_OUT);
      },
      refreshUser: loadUser,
      clearNotice: () => setNotice(null),
    }),
    [broadcast, loadUser, setUser],
  );

  const value = useMemo(() => ({ ...state, notice, ...actions }), [state, notice, actions]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
