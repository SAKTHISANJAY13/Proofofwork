import { Link } from 'react-router';
import Button from '../../components/Button.jsx';
import { useDocumentTitle } from '../../hooks/useDocumentTitle.js';

/**
 * Shown when a route throws while rendering, instead of React Router's default
 * developer screen. Nothing about the error is put on the page (app/errorLogging.js
 * covers the console).
 */
export default function RouteErrorPage() {
  useDocumentTitle('Something went wrong');
  return (
    <div className="mx-auto max-w-xl space-y-4 px-6 py-24">
      <h1 className="text-3xl font-semibold tracking-tight">Something went wrong</h1>
      <p className="text-muted">An unexpected error occurred. Please try again.</p>
      <div className="flex flex-wrap items-center gap-4">
        {/* A full reload also recovers a page that failed to download. */}
        <Button onClick={() => window.location.reload()}>Reload the page</Button>
        <Link to="/" className="text-accent underline-offset-4 hover:underline">
          Back to home
        </Link>
      </div>
    </div>
  );
}
