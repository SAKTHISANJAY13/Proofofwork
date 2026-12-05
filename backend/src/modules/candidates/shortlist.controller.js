import { organizationNotFound } from '../../lib/policies.js';
import { sendSuccess } from '../../lib/response.js';

/**
 * The organization is the one in the URL, which `requireOrgMember` checked, never one
 * from a body. `requireActiveOrg` then replaces `req.membership` with the caller's
 * membership as it is now: if they moved meanwhile, the request is refused rather than
 * answered for either organization.
 */
export function createShortlistController({ shortlist, notes }) {
  const org = (req) => {
    const { orgId } = req.valid.params;
    if (String(req.membership.orgId) !== orgId) throw organizationNotFound();
    return orgId;
  };
  const noContent = (res) => res.status(204).end();

  return {
    async list(req, res) {
      const { items, meta } = await shortlist.list(org(req), req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async save(req, res) {
      await shortlist.save(req.user.id, org(req), req.valid.params.studentId);
      return noContent(res);
    },
    async remove(req, res) {
      await shortlist.remove(req.user.id, org(req), req.valid.params.studentId);
      return noContent(res);
    },
    async listNotes(req, res) {
      const { studentId } = req.valid.params;
      return sendSuccess(res, await notes.list(req.user.id, org(req), studentId));
    },
    async createNote(req, res) {
      const { studentId } = req.valid.params;
      const note = await notes.create(req.user.id, org(req), studentId, req.valid.body);
      return sendSuccess(res, note, { status: 201 });
    },
    async updateNote(req, res) {
      const { studentId, noteId } = req.valid.params;
      const note = await notes.update(req.user.id, org(req), studentId, noteId, req.valid.body);
      return sendSuccess(res, note);
    },
    async removeNote(req, res) {
      const { studentId, noteId } = req.valid.params;
      await notes.remove(req.user.id, org(req), studentId, noteId);
      return noContent(res);
    },
  };
}
