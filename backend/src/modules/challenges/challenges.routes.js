import express, { Router } from 'express';
import { ROLES } from '@proofwork/shared/constants';
import { requireRole } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import {
  adminListQuery,
  challengeParams,
  challengeSlugParams,
  createChallengeSchema,
  draftTestParams,
  editDraftSchema,
  emptySchema,
  publishSchema,
  revisionSchema,
  studentListQuery,
  testCaseSchema,
  testOrderSchema,
  versionParams,
  versionTestParams,
} from './challenges.validators.js';

/** Test cases are up to 1 MB per field; JSON escaping can double that. */
const ADMIN_BODY_LIMIT = '5mb';

/** Responses carry hidden test data and reference solutions: never keep a copy. */
function noStore(_req, res, next) {
  res.set('Cache-Control', 'no-store');
  next();
}

/**
 * /api/challenges: published challenges, for any signed-in user. Read-only.
 */
export function createChallengesRouter({ controller: c, authenticate, limits }) {
  const router = Router();
  router.use(authenticate, limits.challengeReadUser);
  router.get('/', validate({ query: studentListQuery }), c.list);
  router.get('/:slug', validate({ params: challengeSlugParams }), c.detail);
  return router;
}

/**
 * /api/admin/challenges: ADMIN only. The large body parser runs only AFTER the
 * caller is known to be an administrator (app.js skips the global one for this path).
 */
export function createAdminChallengesRouter({ controller: c, authenticate }) {
  const router = Router();
  router.use(
    authenticate,
    requireRole(ROLES.ADMIN),
    noStore,
    express.json({ limit: ADMIN_BODY_LIMIT }),
  );
  const params = validate({ params: challengeParams });
  const testParams = validate({ params: draftTestParams });
  const body = (schema) => validate({ body: schema });

  router.get('/', validate({ query: adminListQuery }), c.list);
  router.post('/', body(createChallengeSchema), c.create);
  router.get('/:id', params, c.detail);
  router.delete('/:id', params, body(revisionSchema), c.remove);

  router.get('/:id/versions/:number', validate({ params: versionParams }), c.version);
  router.get(
    '/:id/versions/:number/tests/:testId',
    validate({ params: versionTestParams }),
    c.testCase,
  );

  router.post('/:id/draft', params, body(revisionSchema), c.startDraft);
  router.patch('/:id/draft', params, body(editDraftSchema), c.editDraft);
  router.delete('/:id/draft', params, body(revisionSchema), c.discardDraft);
  router.post('/:id/draft/tests', params, body(testCaseSchema), c.addTest);
  router.put('/:id/draft/tests/:testId', testParams, body(testCaseSchema), c.replaceTest);
  router.delete('/:id/draft/tests/:testId', testParams, body(revisionSchema), c.removeTest);
  router.put('/:id/draft/test-order', params, body(testOrderSchema), c.reorderTests);

  // Asks the worker to check a published version; nothing runs here.
  router.post(
    '/:id/versions/:number/validate',
    validate({ params: versionParams, body: emptySchema }),
    c.requestValidation,
  );

  router.post('/:id/publish', params, body(publishSchema), c.publish);
  router.post('/:id/archive', params, body(revisionSchema), c.archive);
  return router;
}
