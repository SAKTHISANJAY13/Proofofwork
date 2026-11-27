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
