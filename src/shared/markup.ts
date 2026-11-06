export function assertRenderableText(value: string): void {
  for (const character of value) {
    const point = character.codePointAt(0)
    if (
      point === undefined ||
      !(
        point === 0x09 ||
        point === 0x0a ||
        point === 0x0d ||
        (point >= 0x20 && point <= 0xd7ff) ||
        (point >= 0xe000 && point <= 0xfffd) ||
        (point >= 0x10000 && point <= 0x10ffff)
      )
    ) {
      throw new RangeError(
        'Listening text contains a character that markup cannot preserve.',
      )
    }
  }
}

export function escapeHtml(value: string): string {
  assertRenderableText(value)
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('\r', '&#13;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\t', '&#9;')
}
