/**
 * Code that is being written, held in MEMORY ONLY (P7-15): never in local or session
 * storage, IndexedDB, a cookie, a URL or router state. It survives moving around the
 * app and signing in again in the same tab. Closing or reloading the tab loses it, so
 * the browser warns first.
 */
const drafts = new Map(); // "<userId> <slug>" → draft

const EMPTY = Object.freeze({ code: '', language: null, sent: null, request: null });
const keyOf = (userId, slug) => `${userId} ${slug}`;

const isUnsent = (draft) => draft.code.trim() !== '' && draft.code !== draft.sent;
const hasUnsent = () => [...drafts.values()].some(isUnsent);

const warn = (event) => {
  event.preventDefault();
  event.returnValue = '';
};

/** Warn about closing the tab only while there is something to lose. */
function watch() {
  if (hasUnsent()) window.addEventListener('beforeunload', warn);
  else window.removeEventListener('beforeunload', warn);
}

/** A version 4 UUID. `randomUUID` exists only on https and localhost. */
function newRequestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

export const draftStore = {
  get: (userId, slug) => drafts.get(keyOf(userId, slug)) ?? EMPTY,

  save(userId, slug, changes) {
    const draft = { ...this.get(userId, slug), ...changes };
    drafts.set(keyOf(userId, slug), draft);
    watch();
    return draft;
  },

  /**
   * The id to send with a submission. Sending the same thing again (after a lost
   * response, say) reuses it, so the server stores it once.
   */
  requestIdFor(userId, { challenge, version, language, sourceCode }) {
    const fingerprint = JSON.stringify([version, language, sourceCode]);
    const { request } = this.get(userId, challenge);
    if (request?.fingerprint === fingerprint) return request.id;
    const id = newRequestId();
    this.save(userId, challenge, { request: { id, fingerprint } });
    return id;
  },

  hasUnsent,

  /** Ask before an action that would discard unsent code, such as signing out. */
  confirmDiscard: () => !hasUnsent() || window.confirm('Discard the code you haven’t submitted?'),

  /** Another account signed in: nothing of anyone else's stays. */
  retainOnly(userId) {
    for (const key of drafts.keys()) {
      if (!key.startsWith(`${userId} `)) drafts.delete(key);
    }
    watch();
  },

  clear() {
    drafts.clear();
    watch();
  },
};
