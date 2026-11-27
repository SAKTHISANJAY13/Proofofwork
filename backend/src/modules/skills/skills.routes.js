import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { searchSkillsQuery } from './skills.validators.js';

/** /api/skills: any signed-in user (students claim; employers will filter by skill). */
export function createSkillsRouter({ controller, authenticate }) {
  const router = Router();
  router.get('/', authenticate, validate({ query: searchSkillsQuery }), controller.search);
  router.get('/categories', authenticate, controller.categories);
  return router;
}
