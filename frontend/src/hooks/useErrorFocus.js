import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * After a failed attempt to send, take the person to what is wrong: the first invalid
 * field, or, when the failure belongs to no field, back to the control they pressed
 * (it was disabled while sending, which drops focus). Focusing a field reads out its
 * label and message, so field messages need no live region of their own.
 *
 * Only an attempt arms it, and typing, a key press or a click disarms it, so errors that
 * appear while someone is working never take their focus.
 *
 * @param {React.RefObject<HTMLElement>} root contains the fields
 * @returns {(pressed?: Element) => void} call when the person asks to send
 */
export function useErrorFocus(root) {
  const attempt = useRef(null); // the element pressed

  useEffect(() => {
    const disarm = () => {
      attempt.current = null;
    };
    const events = ['keydown', 'pointerdown', 'input'];
    for (const name of events) window.addEventListener(name, disarm, true);
    return () => {
      for (const name of events) window.removeEventListener(name, disarm, true);
    };
  }, []);

  // Every render: errors arrive with whichever render the answer causes. A layout effect,
  // so that focus moves in the same commit that shows the error, not some time after.
  useLayoutEffect(() => {
    const pressed = attempt.current;
    if (!pressed || !root.current) return;
    const invalid = [...root.current.querySelectorAll('[aria-invalid="true"]')].find(
      (el) => !el.matches(':disabled'),
    );
    if (invalid) {
      attempt.current = null;
      // Already there (Enter in the field): leave and return, so it is read again.
      if (document.activeElement === invalid) invalid.blur();
      invalid.focus();
      return;
    }
    const failed = root.current.querySelector('[role="alert"]');
    if (!failed || pressed.matches(':disabled') || !pressed.isConnected) return;
    attempt.current = null;
    if (document.activeElement === document.body) pressed.focus();
  });

  return (pressed) => {
    attempt.current = pressed ?? document.activeElement;
  };
}
