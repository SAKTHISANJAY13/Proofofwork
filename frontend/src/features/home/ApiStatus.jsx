import { useEffect, useState } from 'react';
import { CircleCheck, CircleAlert, LoaderCircle } from 'lucide-react';
import { http } from '../../services/http.js';

/**
 * Small development aid: shows whether the frontend can reach the API (through the
 * Vite proxy) and whether the API can reach MongoDB.
 */
export default function ApiStatus() {
  const [state, setState] = useState({ phase: 'loading' });

  useEffect(() => {
    let cancelled = false;
    http
      .get('/health')
      .then((res) => !cancelled && setState({ phase: 'done', health: res.data.data }))
      .catch((err) => !cancelled && setState({ phase: 'error', message: err.message }));
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.phase === 'loading') {
    return (
      <StatusRow icon={LoaderCircle} tone="text-muted" spin>
        Checking API…
      </StatusRow>
    );
  }

  if (state.phase === 'error') {
    return (
      <StatusRow icon={CircleAlert} tone="text-danger">
        API unreachable — {state.message}
      </StatusRow>
    );
  }

  const ok = state.health.status === 'ok';
  return (
    <StatusRow icon={ok ? CircleCheck : CircleAlert} tone={ok ? 'text-success' : 'text-warning'}>
      API {ok ? 'healthy' : 'degraded'} · MongoDB {state.health.services.mongodb}
    </StatusRow>
  );
}

function StatusRow({ icon: Icon, tone, spin = false, children }) {
  return (
    <p
      role="status"
      className="inline-flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-1.5 text-sm text-muted"
    >
      <Icon className={`size-4 ${tone} ${spin ? 'animate-spin' : ''}`} aria-hidden="true" />
      {children}
    </p>
  );
}
