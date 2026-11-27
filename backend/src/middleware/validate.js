/**
 * Validate request parts with zod schemas and expose the parsed (trimmed, lowercased,
 * defaulted) values as req.valid.{body,query,params}. Failures throw a ZodError, which
 * the error handler turns into 400 VALIDATION_ERROR.
 */
export function validate(schemas) {
  return (req, _res, next) => {
    req.valid ??= {};
    for (const part of ['params', 'query', 'body']) {
      if (schemas[part]) req.valid[part] = schemas[part].parse(req[part] ?? {});
    }
    next();
  };
}
