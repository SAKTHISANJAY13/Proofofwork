import { Router } from 'express';
import { createHealthController } from './health.controller.js';

export function createHealthRouter(deps) {
  const controller = createHealthController(deps);
  const router = Router();
  router.get('/', controller.live);
  router.get('/ready', controller.ready);
  return router;
}
