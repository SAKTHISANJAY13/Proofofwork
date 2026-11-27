import { LoaderCircle } from 'lucide-react';

export default function Spinner({ label = 'Loading…' }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-muted">
      <LoaderCircle className="size-5 animate-spin text-accent" aria-hidden="true" />
      {label}
    </div>
  );
}
