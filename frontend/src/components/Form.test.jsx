import { describe, expect, it } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import Form from './Form.jsx';
import TextField from './TextField.jsx';

/** `answer` plays the validation or the server: what to show after a submission. */
function Harness({ answer }) {
  const [state, setState] = useState({ value: '', errors: {}, failed: null, busy: false });
  return (
    <Form
      onSubmit={(event) => {
        event.preventDefault();
        setState((s) => ({ ...s, errors: {}, failed: null }));
        answer((next) => setState((s) => ({ ...s, ...next })));
      }}
    >
      {state.failed && <p role="alert">{state.failed}</p>}
      <TextField id="a" label="First" error={state.errors.a} onChange={() => {}} value="x" />
      <TextField
        id="b"
        label="Second"
        error={state.errors.b}
        value={state.value}
        onChange={(e) => setState((s) => ({ ...s, value: e.target.value }))}
      />
      <TextField id="c" label="Third" error={state.errors.c} />
      <button type="submit" disabled={state.busy}>
        Send
      </button>
    </Form>
  );
}

const send = () => screen.getByRole('button', { name: 'Send' });
const field = (name) => screen.getByLabelText(name);

describe('Form: where focus goes after a failed submission', () => {
  it('goes to the first invalid field, which is described by its message', () => {
    render(<Harness answer={(show) => show({ errors: { b: 'Too short.', c: 'Missing.' } })} />);
    fireEvent.click(send());
    expect(field('Second')).toHaveFocus();
    expect(field('Second')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Second')).toHaveAccessibleDescription('Too short.');
  });

  it('does so for an answer that arrives later, from the server', async () => {
    let show;
    render(<Harness answer={(s) => (show = s)} />);
    send().focus();
    fireEvent.click(send());
    act(() => show({ busy: true }));
    act(() => show({ busy: false, errors: { c: 'Already taken.' } }));
    expect(field('Third')).toHaveFocus();
  });

  it('returns to the pressed button when the failure belongs to no field', () => {
    let show;
    render(<Harness answer={(s) => (show = s)} />);
    send().focus();
    fireEvent.click(send());
    act(() => show({ busy: true }));
    send().blur(); // what a browser does to a button that is disabled
    act(() => show({ busy: false, failed: 'The server is unreachable.' }));
    expect(screen.getByRole('alert')).toHaveTextContent('unreachable');
    expect(send()).toHaveFocus();
  });

  it('leaves focus alone once the person has carried on typing', () => {
    let show;
    render(<Harness answer={(s) => (show = s)} />);
    fireEvent.click(send());
    field('Second').focus();
    fireEvent.input(field('Second'), { target: { value: 'more' } });
    act(() => show({ errors: { c: 'Missing.' } }));
    expect(field('Second')).toHaveFocus();
  });

  it('does not move focus for an error nobody asked for', () => {
    let show;
    function Late() {
      return <Harness answer={(s) => (show = s)} />;
    }
    render(<Late />);
    fireEvent.click(send());
    fireEvent.keyDown(window, { key: 'Tab' });
    field('First').focus();
    act(() => show({ errors: { b: 'Missing.' } }));
    expect(field('First')).toHaveFocus();
  });
});
