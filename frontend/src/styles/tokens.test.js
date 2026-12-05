// @vitest-environment node
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** WCAG contrast of the design tokens, read from the stylesheet itself. */
const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries(
  [...css.matchAll(/--color-([a-z0-9-]+): #([0-9a-f]{6});/g)].map(([, name, hex]) => [name, hex]),
);

const channels = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
};
const colour = (name) => channels(tokens[name]);
/** `name` at 10 % over white, as in bg-warning/10. */
const tint = (name) => colour(name).map((v) => Math.round(v * 0.1 + 255 * 0.9));

const TEXT = ['fg', 'muted', 'accent', 'accent-2', 'success', 'warning', 'danger'];
const BACKGROUNDS = ['canvas', 'surface', 'elevated'];

describe('design tokens', () => {
  it.each(TEXT.flatMap((text) => BACKGROUNDS.map((bg) => [text, bg])))(
    '%s text is readable on %s',
    (text, bg) => expect(ratio(colour(text), colour(bg))).toBeGreaterThanOrEqual(4.5),
  );

  it.each(['accent', 'success', 'warning', 'danger'])('%s is readable on its own tint', (name) => {
    expect(ratio(colour(name), tint(name))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(colour('muted'), tint(name))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['accent', 'danger'])('text on a %s fill is readable', (fill) => {
    expect(ratio(colour('on-accent'), colour(fill))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['surface', 'canvas'])('control borders stand out from %s', (bg) => {
    expect(ratio(colour('control'), colour(bg))).toBeGreaterThanOrEqual(3);
  });
});
