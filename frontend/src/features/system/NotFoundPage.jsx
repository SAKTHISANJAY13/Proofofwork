import { Link } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import { buttonClass } from '../../components/styles.js';

export default function NotFoundPage() {
  return (
    <section className="max-w-xl space-y-4">
      <p className="text-sm font-medium text-accent-2">404</p>
      <h1 className="text-3xl font-semibold tracking-tight">Page not found</h1>
      <p className="text-muted">The page you’re looking for doesn’t exist or has moved.</p>
      <Link to="/" className={buttonClass()}>
        <ArrowLeft className="size-4" aria-hidden="true" />
        Back to home
      </Link>
    </section>
  );
}
