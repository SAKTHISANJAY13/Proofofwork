import { sendSuccess } from '../../lib/response.js';

export function createAdminChallengesController({ queries, authoring, lifecycle, validation }) {
  /** The actor is always the session's user; used only for the audit log. */
  const actor = (req) => ({ id: req.user.id, role: req.user.role });

  /** After a change, answer with the challenge as it is now. */
  async function sendDetail(res, challengeId, extra, status) {
    const detail = await queries.detail(challengeId);
    return sendSuccess(res, { ...detail, ...extra }, { status });
  }

  const lifecycleAction = (name) => async (req, res) => {
    await lifecycle[name](actor(req), req.valid.params.id, req.valid.body);
    return sendDetail(res, req.valid.params.id);
  };

  return {
    async list(req, res) {
      const { items, meta } = await queries.list(req.valid.query);
      return sendSuccess(res, items, { meta });
    },
    async detail(req, res) {
      return sendDetail(res, req.valid.params.id);
    },
    async version(req, res) {
      const { id, number } = req.valid.params;
      return sendSuccess(res, await queries.version(id, number));
    },
    async testCase(req, res) {
      const { id, number, testId } = req.valid.params;
      return sendSuccess(res, await queries.testCase(id, number, testId));
    },

    /** 202: the worker checks it later; the version page shows the outcome. */
    async requestValidation(req, res) {
      const { id, number } = req.valid.params;
      await validation.request(actor(req), id, number);
      return sendSuccess(res, { requested: true }, { status: 202 });
    },

    async create(req, res) {
      const id = await authoring.create(actor(req), req.valid.body);
      return sendDetail(res, id, undefined, 201);
    },
    async editDraft(req, res) {
      await authoring.editDraft(actor(req), req.valid.params.id, req.valid.body);
      return sendDetail(res, req.valid.params.id);
    },
    async addTest(req, res) {
      const { id } = req.valid.params;
      const testCaseId = await authoring.addTest(actor(req), id, req.valid.body);
      return sendDetail(res, id, { testCaseId }, 201);
    },
    async replaceTest(req, res) {
      const { id, testId } = req.valid.params;
      const testCaseId = await authoring.replaceTest(actor(req), id, testId, req.valid.body);
      return sendDetail(res, id, { testCaseId });
    },
    async removeTest(req, res) {
      const { id, testId } = req.valid.params;
      await authoring.removeTest(actor(req), id, testId, req.valid.body);
      return sendDetail(res, id);
    },
    async reorderTests(req, res) {
      await authoring.reorderTests(actor(req), req.valid.params.id, req.valid.body);
      return sendDetail(res, req.valid.params.id);
    },

    publish: lifecycleAction('publish'),
    startDraft: lifecycleAction('startDraft'),
    discardDraft: lifecycleAction('discardDraft'),
    archive: lifecycleAction('archive'),
    async remove(req, res) {
      await lifecycle.remove(actor(req), req.valid.params.id, req.valid.body);
      return res.status(204).end();
    },
  };
}
