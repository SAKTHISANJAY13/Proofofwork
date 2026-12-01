/**
 * The beginning of what a program printed, as text of at most `maxBytes` bytes of
 * UTF-8. Bytes that aren't text become the replacement character, and no character is
 * cut in two.
 *
 * @param {Buffer} output
 * @param {number} maxBytes
 * @returns {{ text: string, truncated: boolean }}
 */
export function preview(output, maxBytes) {
  // With `stream`, an incomplete character at the end is held back, not replaced.
  const decode = (bytes, partial) =>
    new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: partial });

  const long = output.length > maxBytes;
  const text = decode(output.subarray(0, maxBytes), long);
  // A replacement character takes three bytes: the text can outgrow its source.
  const encoded = Buffer.from(text, 'utf8');
  if (encoded.length <= maxBytes) return { text, truncated: long };
  return { text: decode(encoded.subarray(0, maxBytes), true), truncated: true };
}
