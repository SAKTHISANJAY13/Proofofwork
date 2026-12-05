/**
 * Which declared indexes the database lacks. Several rules (one account per address,
 * one evaluation per claim) hold only because of unique indexes, so a production
 * process asks this before it works. Nothing is created or dropped here.
 */

/**
 * @param {object[]} models Mongoose models
 * @returns {Promise<string[]>} names of models with a missing index, or whose indexes
 *   couldn't be read: unknown is not the same as present
 */
export async function modelsMissingIndexes(models) {
  const missing = [];
  for (const model of models) {
    try {
      const { toCreate } = await model.diffIndexes();
      if (toCreate.length) missing.push(model.modelName);
    } catch {
      missing.push(model.modelName);
    }
  }
  return missing;
}
