import { useCallback } from 'react';
import { Link } from 'react-router';
import { LinkIcon } from 'lucide-react';
import ErrorState from '../../../components/ErrorState.jsx';
import Spinner from '../../../components/Spinner.jsx';
import { useResource } from '../../../hooks/useResource.js';
import { publicProfileApi } from '../api.js';
import PublicProfileCard from '../components/PublicProfileCard.jsx';
import { useLinkToken } from '../useLinkToken.js';

function Unavailable({ title, children }) {
  return (
    <div className="mx-auto max-w-md rounded-lg border border-line bg-surface p-6">
      <LinkIcon className="size-6 text-muted" aria-hidden="true" />
      <h1 className="mt-3 text-xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 text-sm text-muted">{children}</p>
      <Link to="/" className="mt-4 inline-block text-sm text-accent hover:underline">
        Go to the home page
      </Link>
    </div>
  );
}

function PublicProfile({ token }) {
  const load = useCallback((options) => publicProfileApi.get(token, options), [token]);
  const { data, error, loading, reload } = useResource(load);

  if (loading) return <Spinner label="Loading profile…" />;
  if (error?.code === 'NOT_FOUND') {
    return (
      <Unavailable title="This profile isn't available">
        The link may have been revoked or replaced. Ask the person who shared it for a new one.
      </Unavailable>
    );
  }
  if (error) {
    return (
      <div className="mx-auto max-w-md">
        <ErrorState title="Couldn't load this profile" error={error} onRetry={reload} />
      </div>
    );
  }
  return <PublicProfileCard profile={data} />;
}

export default function PublicProfilePage() {
  const { token, present } = useLinkToken();
  return (
    <>
      {/* Shared links are private by intent: ask search engines not to index them. */}
      <meta name="robots" content="noindex, nofollow" />
      {token ? (
        <PublicProfile key={token} token={token} />
      ) : (
        <Unavailable title={present ? "This profile isn't available" : 'This link is incomplete'}>
          {present
            ? 'The link is not valid. Check that you copied all of it.'
            : 'Open the full link you were sent. For privacy, its key is removed from the address bar after opening, so reloading this page needs the original link again.'}
        </Unavailable>
      )}
    </>
  );
}
