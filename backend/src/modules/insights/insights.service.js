import { randomUUID } from 'node:crypto';
import { AiUsage, Skill, SkillInsight } from '@proofwork/shared/models';
import { INSIGHT_LIMITS, SKILL_CATEGORIES } from '@proofwork/shared/constants';
import { AppError } from '../../lib/AppError.js';
import { systemClock } from '../../lib/clock.js';
import { withTransaction } from '../../lib/transaction.js';
import { guardActiveUser } from '../../lib/userGuard.js';
import { challengeLabels } from '../challenges/evidenceAccess.js';
import { openChallenges } from '../challenges/insightAccess.js';
import { toCalculation } from '../evidence/evidence.serializers.js';
import { loadEvidence, standing } from '../evidence/statuses.js';
import { claimsOf } from '../students/claimAccess.js';
import { rankCandidates, skillFacts } from './candidates.js';
import { toInsights } from './insights.serializers.js';
import { buildModelInput, fingerprintOf, recentAttempts } from './modelInput.js';
import { checkModelOutput } from './modelOutput.js';
import { OUTPUT_SCHEMA, PROMPT_VERSION, SYSTEM_PROMPT } from './prompt.js';

const order = (skill) => SKILL_CATEGORIES.indexOf(skill.category);

const unavailable = () =>
  new AppError(
    'AI_UNAVAILABLE',
    503,
    'AI explanations are unavailable right now. Try again later.',
  );
const invalid = () =>
  new AppError(
    'AI_INVALID_RESPONSE',
    502,
    'The AI answer could not be used. Nothing was saved. Try again later.',
  );
const consentRequired = () =>
  new AppError('CONSENT_REQUIRED', 409, 'Agree to AI guidance before generating it.');

/** Passed or not, per challenge, across the skills that recorded it. */
function historyOf(rows) {
  const history = new Map();
  for (const { contributions } of rows.values()) {
    for (const { challengeId, passed } of contributions) {
      const id = String(challengeId);
      history.set(id, { passed: passed || Boolean(history.get(id)?.passed) });
    }
  }
  return history;
}

/**
 * A student's own guidance. It reads evidence and challenges and changes neither; the
 * only things it writes are the student's consent and analysis, and a usage count.
 *
 * @param {object} deps
 * @param {{ name: string, model: string, generate: Function } | null} [deps.provider]
 *   null when AI is not configured
 */
export function createInsightsService({ env, logger, clock = systemClock, provider = null }) {
  async function gather(studentId) {
    const [claims, evidence, skills, challenges] = await Promise.all([
      claimsOf(studentId),
      loadEvidence(studentId),
      Skill.find({}).lean(),
      openChallenges(),
    ]);
    skills.sort((a, b) => order(a) - order(b) || a.nameKey.localeCompare(b.nameKey));
    const facts = skillFacts({
      skills,
      claimed: new Set(claims.keys()),
      standing: (id, claimed) => standing(evidence, id, claimed),
    });
    return {
      calculation: toCalculation(evidence.state),
      rows: evidence.rows,
      facts,
      challenges,
      candidates: rankCandidates({ facts, challenges, history: historyOf(evidence.rows) }),
      skills: new Map(skills.map((s) => [String(s._id), s])),
    };
  }

  async function modelRequest({ facts, candidates, rows, skills }) {
    const slugById = new Map([...skills].map(([id, skill]) => [id, skill.slug]));
    const attempts = recentAttempts(rows, slugById);
    const labels = await challengeLabels(attempts.map((a) => a.challengeVersionId));
    const built = buildModelInput({ facts, candidates, attempts, labels, slugById });
    const fingerprint = fingerprintOf({
      input: built.input,
      prompt: PROMPT_VERSION,
      system: SYSTEM_PROMPT,
      schema: OUTPUT_SCHEMA,
      provider: provider.name,
      model: provider.model,
    });
    return { ...built, fingerprint };
  }

  /** Consent and analysis, ignoring one past its time (the database removes it late). */
  const stored = (studentId) =>
    SkillInsight.findOne({ studentId, expiresAt: { $gt: clock.now() } }).lean();

  const blockedBy = ({ calculation, rows }) => {
    if (calculation.pending) return 'EVIDENCE_PENDING';
    return rows.size === 0 ? 'NOTHING_TO_ANALYZE' : null;
  };

  async function aiView(gathered, record) {
    const consented = Boolean(record);
    if (!provider) return { state: 'UNAVAILABLE', consented };
    const base = {
      consented,
      provider: provider.name,
      consentVersion: INSIGHT_LIMITS.CONSENT_VERSION,
      blocked: blockedBy(gathered),
    };
    if (record?.consentVersion !== INSIGHT_LIMITS.CONSENT_VERSION) {
      return { ...base, state: 'CONSENT_REQUIRED' };
    }
    if (!record.analysis) return { ...base, state: 'NOT_GENERATED' };
    const { fingerprint } = await modelRequest(gathered);
    const current = !gathered.calculation.pending && fingerprint === record.fingerprint;
    return { ...base, state: current ? 'CURRENT' : 'OUTDATED', record };
  }

  async function overview(studentId) {
    const [gathered, record] = await Promise.all([gather(studentId), stored(studentId)]);
    return toInsights({
      ...gathered,
      recommended: gathered.candidates.slice(0, INSIGHT_LIMITS.RECOMMENDATIONS_MAX),
      ai: await aiView(gathered, record),
    });
  }

  /**
   * Record consent and take the one generation slot this student has. Consent is judged
   * again here: it may have been withdrawn since `generate` first read it.
   * @param {boolean} consenting whether this request itself carries consent
   */
  function takeLease(studentId, token, consenting) {
    const now = clock.now();
    return withTransaction(async (session) => {
      await guardActiveUser(studentId, session);
      const record = await SkillInsight.findOne({ studentId }).session(session).lean();
      if (record?.leaseUntil > now) {
        throw new AppError(
          'GENERATION_IN_PROGRESS',
          409,
          'Your guidance is already being generated.',
        );
      }
      const agreed = record?.consentVersion === INSIGHT_LIMITS.CONSENT_VERSION;
      if (!agreed && !consenting) throw consentRequired();
      await SkillInsight.updateOne(
        { studentId },
        {
          $set: {
            consentVersion: INSIGHT_LIMITS.CONSENT_VERSION,
            consentedAt: agreed ? record.consentedAt : now,
            // Longer than a call and its retry can take.
            leaseUntil: new Date(now.getTime() + env.AI_TIMEOUT_MS * 2 + 30_000),
            leaseToken: token,
            expiresAt: new Date(now.getTime() + INSIGHT_LIMITS.RETENTION_MS),
          },
        },
        { upsert: true, session },
      );
    });
  }

  const releaseLease = (studentId, token) =>
    SkillInsight.updateOne(
      { studentId, leaseToken: token },
      { $set: { leaseUntil: null, leaseToken: null } },
    );

  const today = () => clock.now().toISOString().slice(0, 10);

  /** Count a call before making it, so concurrent requests can't pass the cap. */
  async function reserveCall(retried = false) {
    try {
      await AiUsage.updateOne(
        { _id: today(), calls: { $lt: env.AI_DAILY_CALL_LIMIT } },
        { $inc: { calls: 1 } },
        { upsert: true },
      );
    } catch (err) {
      // The day exists and didn't match: at the cap, or two first calls collided.
      if (err?.code !== 11000) throw err;
      if (!retried) return reserveCall(true);
      logger.warn({ limit: env.AI_DAILY_CALL_LIMIT }, 'AI daily call limit reached');
      throw unavailable();
    }
  }

  /** One provider call. Logs say what happened, never what was sent or received. */
  async function ask(request) {
    const startedAt = Date.now();
    const log = (outcome, extra) =>
      logger.info(
        { outcome, ms: Date.now() - startedAt, model: provider.model, ...extra },
        'AI guidance call',
      );
    let answer;
    try {
      answer = await provider.generate({
        system: SYSTEM_PROMPT,
        input: request.input,
        schema: OUTPUT_SCHEMA,
      });
    } catch (err) {
      const kind = err?.kind === 'INVALID' ? 'INVALID' : 'UNAVAILABLE';
      // The error's name and status only: its message could quote the request.
      log(kind, { error: err?.reason ?? err?.name, status: err?.status });
      throw kind === 'INVALID' ? invalid() : unavailable();
    }
    const tokens = {
      inputTokens: Number(answer.usage?.inputTokens) || 0,
      outputTokens: Number(answer.usage?.outputTokens) || 0,
    };
    await AiUsage.updateOne({ _id: today() }, { $inc: tokens });
    const analysis = checkModelOutput(answer.output, request);
    log(analysis ? 'OK' : 'REJECTED', tokens);
    if (!analysis) throw invalid();
    return analysis;
  }

  function save(studentId, token, request, analysis) {
    const now = clock.now();
    return withTransaction(async (session) => {
      await guardActiveUser(studentId, session);
      const { matchedCount } = await SkillInsight.updateOne(
        { studentId, leaseToken: token },
        {
          $set: {
            analysis: {
              summary: analysis.summary,
              skillNotes: analysis.skillNotes.map((n) => ({ slug: n.skill, note: n.note })),
              recommendations: analysis.recommendations.map(({ ref, reason }) => {
                const candidate = request.refs.get(ref);
                return {
                  challengeId: candidate.challengeId,
                  versionNumber: candidate.versionNumber,
                  reason,
                };
              }),
            },
            fingerprint: request.fingerprint,
            provider: provider.name,
            model: provider.model,
            promptVersion: PROMPT_VERSION,
            generatedAt: now,
            leaseUntil: null,
            leaseToken: null,
            expiresAt: new Date(now.getTime() + INSIGHT_LIMITS.RETENTION_MS),
          },
        },
        { session },
      );
      // Consent was withdrawn while the provider was answering: keep nothing.
      if (!matchedCount) throw consentRequired();
    });
  }

  return {
    overview,

    async generate(studentId, { consent }) {
      if (!provider) throw unavailable();
      const record = await stored(studentId);
      const consenting = consent?.version === INSIGHT_LIMITS.CONSENT_VERSION;
      if (record?.consentVersion !== INSIGHT_LIMITS.CONSENT_VERSION && !consenting) {
        throw consentRequired();
      }

      const gathered = await gather(studentId);
      const blocked = blockedBy(gathered);
      if (blocked === 'EVIDENCE_PENDING') {
        throw new AppError(blocked, 409, 'Your evidence is being recalculated. Try again shortly.');
      }
      if (blocked) {
        throw new AppError(blocked, 409, 'There are no results to analyse yet.');
      }
      const request = await modelRequest(gathered);
      // The same input would only buy the same answer again.
      if (record?.analysis && record.fingerprint === request.fingerprint) {
        return overview(studentId);
      }

      const token = randomUUID();
      await takeLease(studentId, token, consenting);
      try {
        await reserveCall();
        await save(studentId, token, request, await ask(request));
      } catch (err) {
        await releaseLease(studentId, token);
        throw err;
      }
      return overview(studentId);
    },

    /** Withdraws consent and deletes the analysis. */
    async remove(studentId) {
      await SkillInsight.deleteOne({ studentId });
    },
  };
}
