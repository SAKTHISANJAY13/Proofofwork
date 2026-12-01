/**
 * Mongoose middleware that rejects any update touching the given paths.
 * `immutable: true` on a schema path only silently drops such updates; this makes
 * an attempted change a loud error instead, so bugs can't go unnoticed.
 */
export function guardImmutablePaths(schema, paths) {
  const touches = (update = {}) =>
    paths.some(
      (p) =>
        p in update || Object.values(update).some((op) => op && typeof op === 'object' && p in op),
    );

  for (const hook of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne']) {
    schema.pre(hook, function () {
      if (touches(this.getUpdate())) {
        throw new Error(`Immutable field(s) cannot be updated: ${paths.join(', ')}`);
      }
    });
  }
}

const UPDATE_HOOKS = ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne'];
const DELETE_HOOKS = ['deleteOne', 'deleteMany', 'findOneAndDelete'];

/** Documents of this schema are written once: every kind of update is an error. */
export function guardNeverUpdated(schema) {
  const refuse = () => {
    throw new Error('These records are immutable: insert a new one instead');
  };
  for (const hook of [...UPDATE_HOOKS, 'findOneAndReplace']) schema.pre(hook, refuse);
  schema.pre('save', function () {
    if (!this.isNew) refuse();
  });
}

/**
 * Only drafts may change: every update or delete must name `state: draftState` in
 * its filter, so it can't match a frozen document. Existing documents can't be
 * re-saved either.
 *
 * @param {object} [options]
 * @param {(hook: string, query: import('mongoose').Query) => boolean} [options.allow]
 *   the one narrow exception a model may make
 */
export function guardDraftOnly(schema, draftState, { allow = () => false } = {}) {
  for (const hook of [...UPDATE_HOOKS, ...DELETE_HOOKS, 'findOneAndReplace']) {
    schema.pre(hook, function () {
      if (this.getFilter().state !== draftState && !allow(hook, this)) {
        throw new Error(`Only ${draftState} documents can be changed: filter by state`);
      }
    });
  }
  schema.pre('save', function () {
    if (!this.isNew) throw new Error('Use a filtered update, not save()');
  });
}
