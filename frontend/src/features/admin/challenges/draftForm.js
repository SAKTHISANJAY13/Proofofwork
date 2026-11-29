/** The draft editor's form state, what changed in it, and merging with newer saves. */

export const FIELD_LABELS = Object.freeze({
  title: 'Title',
  slug: 'Address',
  difficulty: 'Difficulty',
  topicIds: 'Topics',
  timeLimitMs: 'Time limit',
  memoryLimitMb: 'Memory limit',
  statement: 'Problem',
  inputFormat: 'Input',
  outputFormat: 'Output',
  constraints: 'Constraints',
  referenceSolution: 'Reference solution',
});

/** Form state from a challenge that has a draft. */
export function toForm({ slug, draft }) {
  return {
    title: draft.title,
    slug,
    difficulty: draft.difficulty,
    topicIds: draft.skills.filter((s) => s.kind === 'TOPIC').map((s) => s.id),
    timeLimitMs: String(draft.limits.timeLimitMs),
    memoryLimitMb: String(draft.limits.memoryLimitMb),
    statement: draft.statement,
    inputFormat: draft.inputFormat,
    outputFormat: draft.outputFormat,
    constraints: draft.constraints,
    referenceSolution: draft.referenceSolution?.sourceCode ?? '',
  };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const changedFields = (form, base) =>
  Object.keys(base).filter((field) => !same(form[field], base[field]));

/** The PATCH body for what changed, or null when nothing did. */
export function toChanges(form, base) {
  const changes = {};
  for (const field of changedFields(form, base)) {
    if (field === 'timeLimitMs' || field === 'memoryLimitMb') {
      changes.limits = { ...changes.limits, [field]: Number(form[field]) };
    } else if (field === 'referenceSolution') {
      changes.referenceSolution = form[field].trim()
        ? { language: 'cpp17', sourceCode: form[field] }
        : null;
    } else changes[field] = form[field];
  }
  return Object.keys(changes).length ? changes : null;
}

/**
 * The draft was saved elsewhere meanwhile: keep this person's edits on top of the
 * latest version. `conflicts` are the fields both changed, so they can be checked
 * before saving again.
 */
export function rebase(form, base, latest) {
  const mine = changedFields(form, base);
  return {
    form: { ...latest, ...Object.fromEntries(mine.map((f) => [f, form[f]])) },
    base: latest,
    conflicts: mine.filter((f) => !same(latest[f], base[f]) && !same(latest[f], form[f])),
  };
}

/** Server field paths → form fields. */
export function toFormErrors(errors) {
  return Object.fromEntries(
    Object.entries(errors).map(([path, message]) => [
      path.replace(/^limits\./, '').replace(/\..*$/, ''),
      message,
    ]),
  );
}
