/**
 * Placeholder lines while a panel loads. The bars are decoration; the label is what a
 * screen reader hears.
 */
export default function Skeleton({ label, lines = 3 }) {
  return (
    <div role="status" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className={`h-4 animate-pulse rounded bg-elevated motion-reduce:animate-none ${i % 2 ? 'w-2/3' : 'w-full'}`}
        />
      ))}
    </div>
  );
}
