import { useEffect } from 'react';
import { useBlocker } from 'react-router';

// What the page on screen would lose, for actions that aren't plain navigation.
let pending = null;

/** Ask before an action (such as signing out) that would discard unsaved work. */
export function confirmDiscard() {
  return !pending || window.confirm(pending);
}

/**
 * Protect unsaved form input: ask before navigating to another page in the app, and
 * let the browser warn before closing or reloading the tab. Use it once per page
 * (React Router supports a single blocker at a time).
 *
 * @param {string|null} warning what would be lost, or null when there's nothing to protect
 */
export function useUnsavedChanges(warning) {
  const dirty = Boolean(warning);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );

  useEffect(() => {
    pending = warning;
    return () => {
      pending = null;
    };
  }, [warning]);

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm(warning)) blocker.proceed();
    else blocker.reset();
  }, [blocker, warning]);

  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}
