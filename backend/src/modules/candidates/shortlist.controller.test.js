import { describe, expect, it, vi } from 'vitest';
import { createShortlistController } from './shortlist.controller.js';

const URL_ORG = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER_ORG = 'bbbbbbbbbbbbbbbbbbbbbbbb';

describe('which organization a shortlist request is for', () => {
  const service = () => new Proxy({}, { get: (t, name) => (t[name] ??= vi.fn()) });
  // As the guards leave it when the caller changed organization between them.
  const moved = {
    user: { id: 'u' },
    membership: { orgId: OTHER_ORG },
    valid: { params: { orgId: URL_ORG, studentId: 's', noteId: 'n' }, query: {}, body: {} },
  };

  it.each(['list', 'save', 'remove', 'listNotes', 'createNote', 'updateNote', 'removeNote'])(
    'refuses %s without reaching either organization',
    async (action) => {
      const shortlist = service();
      const notes = service();
      const controller = createShortlistController({ shortlist, notes });

      await expect(controller[action](moved, {})).rejects.toMatchObject({ status: 404 });

      const calls = [shortlist, notes].flatMap((s) => Object.values(s));
      expect(calls.flatMap((fn) => fn.mock.calls)).toEqual([]);
    },
  );
});
