/**
 * Canonical comparison key for human-entered names: Unicode NFKC, lowercase,
 * whitespace collapsed and trimmed. "Dynamic  Programming", " dynamic programming"
 * and "ＤＹＮＡＭＩＣ programming" all produce "dynamic programming".
 */
export function normalizeKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * URL-safe slug from a name: "Two Pointers & Sliding Window" → "two-pointers-sliding-window".
 * Symbols that carry meaning in skill names are spelled out first ("C++" → "cpp",
 * "C#" → "csharp", "Node.js" → "nodejs") so they don't collapse to the same slug.
 */
export function slugify(value) {
  return normalizeKey(value)
    .replace(/\+\+/g, 'pp')
    .replace(/#/g, 'sharp')
    .replace(/\.js\b/g, 'js')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // drop accents
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Escape a string for safe use inside a RegExp (user search input). */
export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
