import { sendSuccess } from '../../lib/response.js';
import { PUBLIC_TOKEN_HEADER } from './publicLink.js';

export function createStudentsController({ service }) {
  return {
    async getProfile(req, res) {
      return sendSuccess(res, await service.getOwnProfile(req.user.id));
    },
    async updateProfile(req, res) {
      return sendSuccess(res, await service.updateOwnProfile(req.user.id, req.valid.body));
    },
    async updateVisibility(req, res) {
      return sendSuccess(
        res,
        await service.setDiscoverable(req.user.id, req.valid.body.discoverable),
      );
    },
    async createPublicLink(req, res) {
      return sendSuccess(res, await service.createPublicLink(req.user.id), { status: 201 });
    },
    async revokePublicLink(req, res) {
      await service.revokePublicLink(req.user.id);
      res.status(204).end();
    },
    async listClaims(req, res) {
      return sendSuccess(res, await service.listClaims(req.user.id));
    },
    async claimSkill(req, res) {
      return sendSuccess(res, await service.claimSkill(req.user.id, req.valid.body.skillId), {
        status: 201,
      });
    },
    async unclaimSkill(req, res) {
      await service.unclaimSkill(req.user.id, req.valid.params.skillId);
      res.status(204).end();
    },
    async getPublicProfile(req, res) {
      // The token arrives only in a header: never in the path or query string.
      return sendSuccess(res, await service.getPublicProfile(req.get(PUBLIC_TOKEN_HEADER)));
    },
  };
}
