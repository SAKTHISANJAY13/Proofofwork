const formatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

/** "12 Mar 2026" in the reader's locale; empty for a missing or unreadable value. */
export function formatDate(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? formatter.format(date) : '';
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
});

/** The date with the time of day, for things that happen many times a day. */
export function formatDateTime(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? timeFormatter.format(date) : '';
}
