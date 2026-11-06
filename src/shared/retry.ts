export function parseRetryAfter(
  value: string | null,
  now: number,
): number | null {
  if (value === null) {
    return null
  }
  if (/^[0-9]+$/u.test(value)) {
    const milliseconds = Number(value) * 1000
    return Number.isSafeInteger(milliseconds) &&
      milliseconds <= 8_640_000_000_000_000 - now
      ? milliseconds
      : null
  }
  if (!/^[A-Za-z]{3}, /u.test(value)) {
    return null
  }
  const date = Date.parse(value)
  return Number.isFinite(date) && date > now ? date - now : null
}
