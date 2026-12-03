import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2 } from 'lucide-react';
import Alert from '../../../components/Alert.jsx';
import Button from '../../../components/Button.jsx';
import { useSubmit } from '../../../hooks/useSubmit.js';
import { errorMessage } from '../../../services/errors.js';
import { studentsApi } from '../api.js';

const NOT_COPIED =
  "You haven't copied your new public link yet, and it can't be shown again. Leave anyway?";

/**
 * Create, regenerate and revoke the public link. The raw link exists only in this
 * component's memory (never in storage): the server keeps just its hash, so once the
 * student leaves, it can't be shown again.
 */
export default function PublicLinkPanel({ link, verified, onChanged, onDirtyChange }) {
  const [shown, setShown] = useState(null); // { url, createdAt }
  const [copyState, setCopyState] = useState('idle');
  const [create, createState] = useSubmit(studentsApi.createPublicLink);
  const [revoke, revokeState] = useSubmit(studentsApi.revokePublicLink);
  const inputRef = useRef(null);

  // A link regenerated elsewhere makes the one shown here dead: stop showing it.
  const stale = shown && link.createdAt && link.createdAt !== shown.createdAt;
  const visible = shown && !stale ? shown : null;
  const unsaved = Boolean(visible) && copyState !== 'copied';

  useEffect(() => {
    onDirtyChange('public-link', unsaved ? NOT_COPIED : null);
    return () => onDirtyChange('public-link', null);
  }, [unsaved, onDirtyChange]);

  const active = link.active || Boolean(visible);
  const busy = createState.submitting || revokeState.submitting;
  const error = createState.error ?? revokeState.error;

  async function onCreate() {
    if (
      active &&
      !window.confirm('Create a new link? Your current link will stop working immediately.')
    ) {
      return;
    }
    const res = await create();
    if (res.ok) {
      setShown({
        url: `${window.location.origin}${res.result.urlPath}`,
        createdAt: res.result.createdAt,
      });
      setCopyState('idle');
    }
    onChanged();
  }

  async function onRevoke() {
    if (!window.confirm('Revoke your public link? Anyone who has it will lose access immediately.'))
      return;
    const res = await revoke();
    if (res.ok) setShown(null);
    onChanged();
  }

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(visible.url);
      setCopyState('copied');
    } catch {
      inputRef.current?.select();
      setCopyState('manual');
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium">Public link</h3>
        <p className="mt-0.5 text-sm text-muted">
          Anyone with the link can view your profile without signing in. It's separate from
          discoverability: turning one off doesn't turn off the other.
        </p>
      </div>

      <div className="rounded-md border border-line bg-canvas p-4 text-sm">
        <p className="font-medium">What the link shows</p>
        <p className="mt-1 text-muted">
          Your name, headline, bio, education, location (only if you added one), links and claimed
          skills with their evidence status.
        </p>
        <p className="mt-2 text-muted">Never shown: your email address or account details.</p>
      </div>

      {error && <Alert tone="error">{errorMessage(error)}</Alert>}

      {visible ? (
        <div className="space-y-2 rounded-md border border-accent/50 bg-accent/10 p-4">
          <p className="text-sm font-medium">Copy your link now. It's shown only once.</p>
          <p className="text-sm text-muted">
            ProofWork keeps only a fingerprint of it, so it can't be displayed again. If you lose
            it, create a new one.
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              ref={inputRef}
              readOnly
              aria-label="Your public profile link"
              value={visible.url}
              onFocus={(e) => e.target.select()}
              className="min-w-0 flex-1 rounded-md border border-line bg-canvas px-3 py-2 font-mono text-xs"
            />
            <Button variant="secondary" onClick={onCopy}>
              {copyState === 'copied' ? (
                <Check className="size-4 text-success" aria-hidden="true" />
              ) : (
                <Copy className="size-4" aria-hidden="true" />
              )}
              Copy link
            </Button>
          </div>
          <p role="status" className="text-xs text-muted">
            {copyState === 'copied' && 'Link copied.'}
            {copyState === 'manual' && 'Press Ctrl+C or ⌘C to copy the selected link.'}
          </p>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm">
          <Link2
            className={`size-4 ${active ? 'text-success' : 'text-muted'}`}
            aria-hidden="true"
          />
          {active
            ? `A public link is active${link.createdAt ? ` (created ${new Date(link.createdAt).toLocaleDateString()})` : ''}.`
            : 'No public link. Your profile can’t be opened without signing in.'}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          variant={active ? 'secondary' : 'primary'}
          onClick={onCreate}
          loading={createState.submitting}
          disabled={!verified || busy}
        >
          {active ? 'Create a new link' : 'Create public link'}
        </Button>
        {active && (
          <Button
            variant="danger"
            onClick={onRevoke}
            loading={revokeState.submitting}
            disabled={busy}
          >
            Revoke link
          </Button>
        )}
      </div>
    </div>
  );
}
