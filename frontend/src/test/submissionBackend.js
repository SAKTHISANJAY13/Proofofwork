import { challengePage, installStudentChallenges } from './challengeBackend.js';
import { fail, ok, student } from './fakeBackend.js';

export const SUB_ID = 'a'.repeat(24);
export const RETRY_ID = 'b'.repeat(24);

export const summary = (over = {}) => ({
  id: SUB_ID,
  state: 'QUEUED',
  verdict: null,
  testsPassed: null,
  testsTotal: null,
  attempt: 1,
  retryOf: null,
  retryId: null,
  canRetry: false,
  challenge: { slug: 'sum-two', title: 'Sum Two Numbers', status: 'PUBLISHED' },
  version: 1,
  language: 'cpp17',
  createdAt: '2026-11-28T10:00:00Z',
  stateChangedAt: '2026-11-28T10:00:00Z',
  ...over,
});

export const detail = (over = {}) => ({
  ...summary(),
  sourceCode: 'int main() {\n\treturn 0;\n}\n',
  sourceBytes: 27,
  evaluation: null,
  ...over,
});

export const failed = (over = {}) => detail({ state: 'INTERNAL_ERROR', canRetry: true, ...over });

const example = (number, verdict, over = {}) => ({
  number,
  verdict,
  cpuTimeMs: 12,
  memoryKb: 1536,
  outputTooLarge: false,
  output: '3\n',
  outputTruncated: false,
  ...over,
});

/** An evaluated submission: one of two examples wrong, two of three hidden right. */
export const evaluated = (evaluation = {}, over = {}) =>
  detail({
    state: 'COMPLETED',
    verdict: 'WRONG_ANSWER',
    testsPassed: 3,
    testsTotal: 5,
    evaluation: {
      compiler: 'GNU g++ 14.2.0 -std=c++17 -O2 -static',
      evaluatedAt: '2026-11-28T10:00:05Z',
      compileOutput: null,
      firstFailure: { visibility: 'PUBLIC', verdict: 'WRONG_ANSWER' },
      runtimeError: null,
      cpuTimeMs: 12,
      memoryKb: 1536,
      publicTests: [
        example(1, 'ACCEPTED', { cpuTimeMs: 0, memoryKb: 1024 }),
        example(2, 'WRONG_ANSWER', { output: '41\n' }),
      ],
      hiddenTests: { total: 3, passed: 2 },
      ...evaluation,
    },
    ...over,
  });

export const notCompiled = (compileOutput) =>
  evaluated(
    {
      compileOutput,
      firstFailure: null,
      cpuTimeMs: null,
      memoryKb: null,
      publicTests: [
        example(1, null, { cpuTimeMs: null, memoryKb: null, output: null }),
        example(2, null, { cpuTimeMs: null, memoryKb: null, output: null }),
      ],
      hiddenTests: { total: 3, passed: 0 },
    },
    { verdict: 'COMPILATION_ERROR', testsPassed: 0 },
  );

/** What the status route returns for a record. */
export const statusOf = (submission) => {
  const { id, state, verdict, testsPassed, testsTotal } = submission;
  const { attempt, retryId, canRetry, stateChangedAt } = submission;
  return {
    id,
    state,
    verdict,
    testsPassed,
    testsTotal,
    attempt,
    retryId,
    canRetry,
    stateChangedAt,
  };
};

/**
 * The student's submission API, on top of the challenge fakes. `state.records` maps an
 * id to what GET returns; the status route reads the same records, so a test changes
 * one object to move a submission along.
 */
export function installStudentSubmissions({
  user = student,
  records = [detail()],
  pageSize = 20,
  pages = { 'sum-two': challengePage() },
  routes = {},
} = {}) {
  const state = { records: Object.fromEntries(records.map((r) => [r.id, r])), created: [] };
  const missing = () => fail(404, 'NOT_FOUND', 'Submission not found');
  const one = (id) => ({
    [`GET /submissions/${id}`]: () => (state.records[id] ? ok(state.records[id]) : missing()),
    [`GET /submissions/${id}/status`]: () =>
      state.records[id] ? ok(statusOf(state.records[id])) : missing(),
    [`GET /submissions/${id}/challenge`]: () =>
      ok({ ...challengePage(), status: 'PUBLISHED', isCurrent: true }),
    [`POST /submissions/${id}/retry`]: () => {
      const original = state.records[id];
      const retry = detail({ id: RETRY_ID, retryOf: id, attempt: original.attempt + 1 });
      state.records[id] = { ...original, retryId: RETRY_ID, canRetry: false };
      state.records[RETRY_ID] = retry;
      return ok(retry, 202);
    },
  });

  const list = ({ params = {} }) => {
    const matching = Object.values(state.records).filter(
      (r) => !params.challenge || r.challenge.slug === params.challenge,
    );
    const from = Number(params.cursor ?? 0);
    const next = from + pageSize < matching.length ? String(from + pageSize) : null;
    const items = matching
      .slice(from, from + pageSize)
      .map(({ sourceCode: _code, sourceBytes: _bytes, evaluation: _result, ...row }) => row);
    return { status: 200, data: { data: items, meta: { limit: pageSize, nextCursor: next } } };
  };

  const fake = installStudentChallenges({
    user,
    pages,
    routes: {
      'GET /submissions': list,
      'POST /submissions': ({ body }) => {
        state.created.push(body);
        const record = detail({ sourceCode: body.sourceCode, version: body.version });
        state.records[record.id] = record;
        return ok(summary({ version: body.version }), 202);
      },
      ...Object.assign({}, ...[SUB_ID, RETRY_ID].map(one)),
      ...routes,
    },
  });
  return Object.assign(fake, { state });
}
