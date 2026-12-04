import { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole, requireVerified } from '../../middleware/authorize.js';
import { requireActiveOrg, requireOrgMember } from '../../middleware/organization.js';
import { validate } from '../../middleware/validate.js';
import { noQuery, pageQuery } from './candidates.validators.js';
import {
  createNoteSchema,
  entryParams,
  noteParams,
  orgParams,
  updateNoteSchema,
} from './shortlist.validators.js';

/** Private to the organization, and visibility can change at any moment. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/**
 * /api/organizations/:orgId: the shortlist and notes of the caller's own, ACTIVE
 * organization. Another organization's id answers 404. The guards are attached per
 * route, so they never affect the organization routes that share the path.
 */
export function createShortlistRouter({ controller: c, authenticate, limits }) {
  const router = Router({ mergeParams: true });
  const member = (params, limit) => [
    noStore,
    authenticate,
    requireRole(ROLES.EMPLOYER),
    requireVerified,
    validate({ params }),
    requireOrgMember(),
    requireActiveOrg,
    limit,
  ];
  const read = (params) => member(params, limits.candidateReadUser);
  const write = (params) => member(params, limits.shortlistWriteUser);
  const notes = '/candidates/:studentId/notes';

  router.get('/saved-candidates', read(orgParams), validate({ query: pageQuery }), c.list);
  router.put(
    '/saved-candidates/:studentId',
    write(entryParams),
    validate({ query: noQuery }),
    c.save,
  );
  router.delete(
    '/saved-candidates/:studentId',
    write(entryParams),
    validate({ query: noQuery }),
    c.remove,
  );
  router.get(notes, read(entryParams), validate({ query: noQuery }), c.listNotes);
  router.post(notes, write(entryParams), validate({ body: createNoteSchema }), c.createNote);
  router.patch(
    `${notes}/:noteId`,
    write(noteParams),
    validate({ body: updateNoteSchema }),
    c.updateNote,
  );
  router.delete(`${notes}/:noteId`, write(noteParams), validate({ query: noQuery }), c.removeNote);
  return router;
}
