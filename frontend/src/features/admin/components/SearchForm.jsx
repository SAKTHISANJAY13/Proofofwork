import { useState } from 'react';
import Button from '../../../components/Button.jsx';
import TextField from '../../../components/TextField.jsx';

/** Search on submit, so typing doesn't send a request per letter. */
export default function SearchForm({ id, label, maxLength, initial = '', onSearch }) {
  const [text, setText] = useState(initial);
  return (
    <form
      role="search"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <div className="min-w-0 flex-1">
        <TextField
          id={id}
          label={label}
          type="search"
          maxLength={maxLength}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <Button type="submit" variant="secondary">
        Search
      </Button>
    </form>
  );
}
