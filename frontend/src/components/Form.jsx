import { useImperativeHandle, useRef } from 'react';
import { useErrorFocus } from '../hooks/useErrorFocus.js';

/**
 * A form whose fields are validated here and by the server, not by the browser. A failed
 * submission moves focus to what is wrong (useErrorFocus).
 */
export default function Form({ ref, onSubmit, children, ...props }) {
  const form = useRef(null);
  useImperativeHandle(ref, () => form.current, []);
  const attempt = useErrorFocus(form);

  return (
    <form
      {...props}
      ref={form}
      noValidate
      onSubmit={(event) => {
        attempt(event.nativeEvent.submitter);
        onSubmit(event);
      }}
    >
      {children}
    </form>
  );
}
