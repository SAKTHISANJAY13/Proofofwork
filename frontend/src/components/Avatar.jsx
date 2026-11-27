/** Initials avatar (decision D7: no picture uploads in the MVP). */
export default function Avatar({ name, className = 'size-14 text-lg' }) {
  const words = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const initials = [words[0], words.length > 1 ? words.at(-1) : null]
    .filter(Boolean)
    .map((w) => [...w][0].toUpperCase())
    .join('');
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full border border-line bg-elevated font-semibold text-accent ${className}`}
    >
      {initials || '?'}
    </span>
  );
}
