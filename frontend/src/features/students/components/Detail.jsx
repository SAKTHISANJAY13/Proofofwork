/** A label/value pair in a saved-profile view; empty values say so plainly. */
export default function Detail({ label, children, empty = 'Not added' }) {
  const hasValue = children !== null && children !== undefined && children !== '';
  return (
    <div>
      <dt className="text-xs font-medium tracking-wide text-muted uppercase">{label}</dt>
      <dd className={`mt-1 text-sm break-words ${hasValue ? '' : 'text-muted'}`}>
        {hasValue ? children : empty}
      </dd>
    </div>
  );
}
