/**
 * Source of "now". Services take a clock instead of calling `new Date()` directly,
 * so tests can move time forward (e.g. 30-day session expiry) deterministically.
 */
export const systemClock = Object.freeze({ now: () => new Date() });
